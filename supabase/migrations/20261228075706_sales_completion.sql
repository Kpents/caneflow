begin;
alter table public.products add column wholesale_price numeric(20,4) check(wholesale_price>0);
alter table public.sales_invoices add column pricing text not null default 'retail' check(pricing in ('retail','wholesale'));
alter table public.business_documents add column pricing text not null default 'retail' check(pricing in ('retail','wholesale'));
create table public.sales_credit_notes (
 id uuid primary key,company_id uuid not null references public.companies(id),invoice_id uuid not null,
 date date not null check(isfinite(date)),reference text not null check(length(trim(reference)) between 1 and 80),reason text not null check(length(trim(reason)) between 3 and 500),amount numeric(20,4) not null check(amount>0),journal_id uuid not null,reversal_id uuid,
 unique(company_id,id),unique(company_id,reference),unique(company_id,journal_id),unique(company_id,reversal_id),
 foreign key(company_id,invoice_id) references public.sales_invoices(company_id,id),foreign key(company_id,journal_id) references public.journals(company_id,id),foreign key(company_id,reversal_id) references public.journals(company_id,id)
);
create index sales_credit_invoice on public.sales_credit_notes(company_id,invoice_id);
create table public.pos_sales (
 id uuid primary key,company_id uuid not null references public.companies(id),invoice_id uuid not null,receipt_id uuid not null,
 date date not null check(isfinite(date)),method text not null check(method in ('cash','bank','mobile_money')),tendered numeric(20,4) not null check(tendered>0),change numeric(20,4) not null check(change>=0),cashier uuid not null references auth.users(id),reference text not null check(length(trim(reference)) between 1 and 80),
 unique(company_id,id),unique(company_id,invoice_id),unique(company_id,receipt_id),unique(company_id,reference),
 foreign key(company_id,invoice_id) references public.sales_invoices(company_id,id),foreign key(company_id,receipt_id) references public.sales_receipts(company_id,id)
);
create index pos_sales_cashier on public.pos_sales(cashier);
create table public.sales_schedules (
 id uuid primary key,company_id uuid not null references public.companies(id),name text not null check(length(trim(name)) between 1 and 150),customer_id uuid not null,
 pricing text not null check(pricing in ('retail','wholesale')),lines jsonb not null check(jsonb_typeof(lines)='array'),starts_on date not null check(isfinite(starts_on)),next_date date not null check(isfinite(next_date) and next_date>=starts_on),ends_on date check(isfinite(ends_on) and ends_on>=starts_on),interval_months integer not null check(interval_months between 1 and 12),anchor_day integer not null check(anchor_day between 1 and 31),terms_days integer not null check(terms_days between 0 and 365),active boolean not null,version integer not null default 1,
 unique(company_id,id),foreign key(company_id,customer_id) references public.customers(company_id,id)
);
create index sales_schedules_customer on public.sales_schedules(company_id,customer_id);
create table public.sales_schedule_occurrences (
 company_id uuid not null,schedule_id uuid not null,date date not null,invoice_id uuid not null,
 primary key(company_id,schedule_id,date),unique(company_id,invoice_id),foreign key(company_id,schedule_id) references public.sales_schedules(company_id,id),foreign key(company_id,invoice_id) references public.sales_invoices(company_id,id)
);
create table cane_private.sales_extra_requests(company_id uuid not null references public.companies(id),key uuid not null,request jsonb not null,result uuid not null,primary key(company_id,key));
do $$declare t text;begin foreach t in array array['sales_credit_notes','pos_sales','sales_schedules','sales_schedule_occurrences'] loop execute format('alter table public.%I enable row level security',t);execute format('revoke all on public.%I from public,anon,authenticated',t);end loop;end$$;
alter table cane_private.sales_extra_requests enable row level security;
revoke all on cane_private.sales_extra_requests from public,anon,authenticated;
create function cane_private.protect_sales_extension() returns trigger language plpgsql set search_path='' as $$begin
 if tg_table_name='sales_credit_notes' and tg_op='UPDATE' and (to_jsonb(new)-'reversal_id')=(to_jsonb(old)-'reversal_id') and old.reversal_id is null and new.reversal_id is not null then return new;end if;
 raise exception 'Posted sales extension facts are immutable; use a linked correction';
end;$$;
create trigger credit_note_history before update or delete on public.sales_credit_notes for each row execute function cane_private.protect_sales_extension();
create trigger pos_history before update or delete on public.pos_sales for each row execute function cane_private.protect_sales_extension();
create trigger schedule_occurrence_history before update or delete on public.sales_schedule_occurrences for each row execute function cane_private.protect_sales_extension();
create function cane_private.unit_price(p_company uuid,p_product uuid,p_pricing text) returns numeric language plpgsql stable security definer set search_path='' as $$
declare v numeric;begin
 if p_pricing not in ('retail','wholesale') or p_pricing is null then raise exception 'Choose retail or wholesale pricing';end if;
 select case p_pricing when 'wholesale' then wholesale_price else price end into v from public.products where company_id=p_company and id=p_product and active;
 if v is null then raise exception 'Product is inactive or selected price is not configured';end if;return v;
end;$$;
create function cane_private.invoice_post_internal(p_company uuid,p_invoice uuid,p_version integer,p_key uuid) returns uuid language plpgsql security definer set search_path='' as $$
declare i public.sales_invoices;s public.sales_settings;l jsonb;j uuid;n text;begin
 if not cane_private.has_role(p_company,array['administrator','accountant','sales']) then raise exception 'Not authorized';end if;
 perform 1 from public.companies where id=p_company and environment='development' for update;if not found then raise exception 'Posting is development-only until tax configuration is approved';end if;
 select * into i from public.sales_invoices where company_id=p_company and id=p_invoice;
 if not found or i.state<>'draft' or i.version is distinct from p_version then raise exception 'Invoice changed; refresh before posting';end if;
 if not exists(select 1 from public.customers where company_id=p_company and id=i.customer_id and active) then raise exception 'Customer is inactive';end if;
 for l in select value from jsonb_array_elements(i.lines) loop if not exists(select 1 from public.products where company_id=p_company and id=(l->>'product_id')::uuid and active and (case i.pricing when 'wholesale' then wholesale_price else price end)=(l->>'price')::numeric) then raise exception 'Product or price changed; resave draft before posting';end if;end loop;
 select * into s from public.sales_settings where company_id=p_company;if not found then raise exception 'Administrator must configure sales account mappings';end if;
 n:='DEV-INV-'||lpad(s.next_number::text,greatest(6,length(s.next_number::text)),'0');
 j:=cane_private.post_internal(p_company,p_key,i.invoice_date,n,'Development sales invoice',jsonb_build_array(jsonb_build_object('account_id',s.receivable,'debit',i.total::text,'credit','0'),jsonb_build_object('account_id',s.revenue,'debit','0','credit',i.total::text)),null);
 update public.sales_settings set next_number=next_number+1 where company_id=p_company;
 update public.sales_invoices set state='posted',number=n,journal_id=j,version=version+1 where company_id=p_company and id=p_invoice;
 return p_invoice;
end;$$;
create function cane_private.invoice_stock_internal(p_company uuid,p_invoice uuid) returns void language plpgsql security definer set search_path='' as $$
declare i public.sales_invoices;s public.operation_settings;l jsonb;v_item uuid;v_moves jsonb:='[]';v_total numeric;j uuid;begin
 if not cane_private.has_role(p_company,array['administrator','accountant','sales']) then raise exception 'Not authorized';end if;
 perform 1 from public.companies where id=p_company for update;
 if exists(select 1 from public.operation_events where company_id=p_company and kind='sale' and document_id=p_invoice) then return;end if;
 select * into s from public.operation_settings where company_id=p_company;if not found then return;end if;
 select * into i from public.sales_invoices where company_id=p_company and id=p_invoice and state='posted';if not found then raise exception 'Posted company invoice required';end if;
 perform cane_private.stock_date(p_company,i.invoice_date);
 for l in select value from jsonb_array_elements(i.lines) loop
  select id into v_item from public.stock_items where company_id=p_company and product_id=(l->>'product_id')::uuid and active;
  if not found then raise exception 'Link every invoiced product to an active finished stock item';end if;
  v_moves:=v_moves||cane_private.consume_stock(p_company,v_item,(l->>'quantity')::numeric,i.invoice_date,false);
 end loop;
 select sum((x->>'cost')::numeric) into v_total from jsonb_array_elements(v_moves) x;if v_total<=0 then raise exception 'Finished stock must have positive cost';end if;
 j:=cane_private.post_internal(p_company,gen_random_uuid(),i.invoice_date,'DEV-COGS-'||p_invoice::text,'Pilot sales cost of goods',jsonb_build_array(jsonb_build_object('account_id',s.cogs,'debit',v_total::text,'credit','0'),jsonb_build_object('account_id',s.finished,'debit','0','credit',v_total::text)),null);
 insert into public.operation_events(id,company_id,kind,reference,date,document_id,amount,detail,journal_id) values(gen_random_uuid(),p_company,'sale','SALE-'||p_invoice::text,i.invoice_date,p_invoice,v_total,jsonb_build_object('consumed',v_moves),j);
end;$$;
create function cane_private.receipt_post_internal(p_company uuid,p_receipt uuid,p_invoice uuid,p_key uuid,p_date date,p_amount text,p_method text,p_reference text) returns uuid language plpgsql security definer set search_path='' as $$
declare i public.sales_invoices;s public.sales_settings;v_paid numeric;v_credit numeric;v_amount numeric;v_account uuid;j uuid;begin
 if not cane_private.has_role(p_company,array['administrator','accountant','sales']) then raise exception 'Not authorized';end if;
 perform 1 from public.companies where id=p_company and environment='development' for update;if not found then raise exception 'Posting is development-only until tax configuration is approved';end if;
 select * into i from public.sales_invoices where company_id=p_company and id=p_invoice and state='posted';if not found then raise exception 'Receipt requires a posted invoice';end if;
 if p_date is null or not isfinite(p_date) or p_date<i.invoice_date or p_date>current_date then raise exception 'Receipt cannot predate the invoice or use a future/nonfinite date';end if;
 if coalesce(p_amount,'') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Amount must be a decimal string';end if;v_amount:=p_amount::numeric;
 select coalesce(sum(amount),0) into v_paid from public.sales_receipts where company_id=p_company and invoice_id=p_invoice and reversal_id is null;
 select coalesce(sum(amount),0) into v_credit from public.sales_credit_notes where company_id=p_company and invoice_id=p_invoice and reversal_id is null;
 if v_amount<=0 or v_amount>i.total-v_paid-v_credit then raise exception 'Receipt exceeds the outstanding balance after credit notes or is zero';end if;
 select * into s from public.sales_settings where company_id=p_company;
 v_account:=case p_method when 'cash' then s.cash when 'bank' then s.bank when 'mobile_money' then s.mobile_money end;if v_account is null then raise exception 'Configure payment accounts and choose cash, bank or mobile money';end if;
 j:=cane_private.post_internal(p_company,p_key,p_date,'DEV-RCT-'||p_receipt::text,'Development sales receipt',jsonb_build_array(jsonb_build_object('account_id',v_account,'debit',v_amount::text,'credit','0'),jsonb_build_object('account_id',s.receivable,'debit','0','credit',v_amount::text)),null);
 insert into public.sales_receipts(id,company_id,invoice_id,amount,receipt_date,method,reference,journal_id) values(p_receipt,p_company,p_invoice,v_amount,p_date,p_method,trim(p_reference),j);return p_receipt;
end;$$;

create or replace function cane_private.sales_command_base(p_company uuid,p_key uuid,p_command jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare op text:=p_command->>'action'; v_id uuid:=(p_command->>'id')::uuid; v_request cane_private.sales_requests%rowtype;
 v_customer public.customers%rowtype; v_product public.products%rowtype; v_invoice public.sales_invoices%rowtype;
 v_receipt public.sales_receipts%rowtype; v_settings public.sales_settings%rowtype;
 v_line jsonb; v_lines jsonb:='[]'; v_amount numeric; v_total numeric:=0; v_qty integer;
 v_pricing text;v_unit numeric;v_wholesale numeric;
 v_journal uuid; v_account uuid; v_number text; v_kind text; v_active boolean; v_count integer:=0;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant','sales']) then raise exception 'Not authorized'; end if;
 perform 1 from public.companies where id=p_company for update;
 if p_key is null or v_id is null or op is null or octet_length(p_command::text)>200000 then raise exception 'Invalid sales command'; end if;
 if op in ('customer','product','draft','post') and (p_command->>'version' is null or coalesce(p_command->>'version','') !~ '^[0-9]{1,9}$') then raise exception 'Record version required'; end if;
 -- Check role BEFORE replay, so revoked financial permissions cannot replay a command.
 if op not in ('customer','draft','discard') and not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Not authorized'; end if;
 if op='settings' and not cane_private.has_role(p_company,array['administrator']) then raise exception 'Not authorized'; end if;
 select * into v_request from cane_private.sales_requests where company_id=p_company and key=p_key;
 if found then
  if v_request.request<>p_command then raise exception 'Idempotency key conflicts with another request'; end if;
  return v_request.result;
 end if;
 if op='customer' then
  select * into v_customer from public.customers where company_id=p_company and id=v_id;
  if found then
   if v_customer.version<>(p_command->>'version')::integer then raise exception 'Record changed; refresh before saving'; end if;
   update public.customers set name=trim(p_command->>'name'),email=trim(coalesce(p_command->>'email','')),phone=trim(coalesce(p_command->>'phone','')),
    address=trim(coalesce(p_command->>'address','')),active=(p_command->>'active')::boolean,version=version+1 where company_id=p_company and id=v_id;
  else
   if coalesce((p_command->>'version')::integer,0)<>0 then raise exception 'Customer not found'; end if;
   insert into public.customers(id,company_id,name,email,phone,address,active) values(v_id,p_company,trim(p_command->>'name'),trim(coalesce(p_command->>'email','')),trim(coalesce(p_command->>'phone','')),trim(coalesce(p_command->>'address','')),(p_command->>'active')::boolean);
  end if;
 elsif op='product' then
  if jsonb_typeof(p_command->'price') is distinct from 'string' or coalesce(p_command->>'price','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Price must be a decimal string'; end if;
  select * into v_product from public.products where company_id=p_company and id=v_id;
  if p_command ? 'wholesale_price' then
   if p_command->'wholesale_price'<>'null'::jsonb and (jsonb_typeof(p_command->'wholesale_price') is distinct from 'string' or coalesce(p_command->>'wholesale_price','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$') then raise exception 'Wholesale price must be a decimal string or null';end if;
   v_wholesale:=(p_command->>'wholesale_price')::numeric;if v_wholesale<=0 then raise exception 'Wholesale price must be positive';end if;
  else v_wholesale:=v_product.wholesale_price;end if;
  if found then
   if v_product.version<>(p_command->>'version')::integer then raise exception 'Record changed; refresh before saving'; end if;
   update public.products set sku=upper(trim(p_command->>'sku')),name=trim(p_command->>'name'),size_ml=(p_command->>'size_ml')::integer,
    price=(p_command->>'price')::numeric,wholesale_price=v_wholesale,active=(p_command->>'active')::boolean,version=version+1 where company_id=p_company and id=v_id;
  else
   if coalesce((p_command->>'version')::integer,0)<>0 then raise exception 'Product not found'; end if;
   insert into public.products(id,company_id,sku,name,size_ml,price,wholesale_price,active,source) values(v_id,p_company,upper(trim(p_command->>'sku')),trim(p_command->>'name'),(p_command->>'size_ml')::integer,(p_command->>'price')::numeric,v_wholesale,(p_command->>'active')::boolean,coalesce(p_command->>'source',''));
  end if;
 elsif op='settings' then
  foreach v_number in array array['receivable','revenue','cash','bank','mobile_money'] loop
   v_account:=(p_command->>v_number)::uuid;
   v_kind:=case when v_number='revenue' then 'Revenue' else 'Asset' end;
   if v_account is null or not exists(select 1 from public.accounts where company_id=p_company and id=v_account and kind=v_kind and active) then raise exception 'Choose active company accounts of the correct type'; end if;
  end loop;
  if (select count(distinct value) from jsonb_each_text(p_command) where key in ('receivable','revenue','cash','bank','mobile_money'))<>5 then raise exception 'Choose distinct control and payment accounts'; end if;
  insert into public.sales_settings(company_id,receivable,revenue,cash,bank,mobile_money) values(p_company,(p_command->>'receivable')::uuid,(p_command->>'revenue')::uuid,(p_command->>'cash')::uuid,(p_command->>'bank')::uuid,(p_command->>'mobile_money')::uuid)
  on conflict(company_id) do update set receivable=excluded.receivable,revenue=excluded.revenue,cash=excluded.cash,bank=excluded.bank,mobile_money=excluded.mobile_money;
  -- A posted receivable must keep its original control account; mappings freeze after posting.
  if exists(select 1 from public.sales_invoices where company_id=p_company and journal_id is not null) then raise exception 'Account mappings freeze after the first invoice posts'; end if;
 elsif op='draft' then
  v_pricing:=coalesce(p_command->>'pricing','retail');if v_pricing not in ('retail','wholesale') then raise exception 'Choose retail or wholesale pricing';end if;
  select * into v_invoice from public.sales_invoices where company_id=p_company and id=v_id;
  if found and (v_invoice.state<>'draft' or v_invoice.version<>(p_command->>'version')::integer) then raise exception 'Invoice changed; refresh before saving'; end if;
  if not found and coalesce((p_command->>'version')::integer,0)<>0 then raise exception 'Invoice not found'; end if;
  select * into v_customer from public.customers where company_id=p_company and id=(p_command->>'customer_id')::uuid and active;
  if not found then raise exception 'Choose an active customer'; end if;
  if jsonb_typeof(p_command->'lines') is distinct from 'array' then raise exception 'Invoice lines required'; end if;
  if jsonb_array_length(p_command->'lines') not between 1 and 50 then raise exception 'Use 1–50 invoice lines'; end if;
  for v_line in select value from jsonb_array_elements(p_command->'lines') loop
   select * into v_product from public.products where company_id=p_company and id=(v_line->>'product_id')::uuid and active;
   if not found then raise exception 'Product must be reviewed, active and belong to this company'; end if;
   if coalesce(v_line->>'quantity','') !~ '^[1-9][0-9]{0,5}$' then raise exception 'Use whole bottle quantities from 1 to 999999'; end if;
   v_qty:=(v_line->>'quantity')::integer; v_unit:=cane_private.unit_price(p_company,v_product.id,v_pricing);v_amount:=v_unit*v_qty; v_total:=v_total+v_amount;
   if v_total>=10000000000000000 then raise exception 'Invoice total exceeds supported precision'; end if;
   v_lines:=v_lines||jsonb_build_array(jsonb_build_object('product_id',v_product.id,'sku',v_product.sku,'name',v_product.name,'size_ml',v_product.size_ml,'quantity',v_qty::text,'price',v_unit::text,'total',v_amount::numeric(20,4)::text));
  end loop;
  insert into public.sales_invoices(id,company_id,customer_id,invoice_date,due_date,notes,lines,total,customer_snapshot,pricing)
   values(v_id,p_company,v_customer.id,(p_command->>'date')::date,(p_command->>'due_date')::date,trim(coalesce(p_command->>'notes','')),v_lines,v_total,to_jsonb(v_customer)-array['company_id','version','active'],v_pricing)
   on conflict(id) do update set customer_id=excluded.customer_id,invoice_date=excluded.invoice_date,due_date=excluded.due_date,notes=excluded.notes,lines=excluded.lines,total=excluded.total,customer_snapshot=excluded.customer_snapshot,pricing=excluded.pricing,version=sales_invoices.version+1 where sales_invoices.company_id=p_company;
  get diagnostics v_count=row_count;
  if v_count<>1 then raise exception 'Invoice identifier already used'; end if;
 elsif op in ('post','discard','cancel','receipt') then
  select * into v_invoice from public.sales_invoices where company_id=p_company and id=case when op='receipt' then (p_command->>'invoice_id')::uuid else v_id end;
  if not found then raise exception 'Invoice not found'; end if;
  if op='discard' then
   if v_invoice.state<>'draft' then raise exception 'Only drafts can be discarded'; end if;
   update public.sales_invoices set state='cancelled',version=version+1 where company_id=p_company and id=v_id;
  else
   if not exists(select 1 from public.companies where id=p_company and environment='development') then raise exception 'Posting is development-only until tax configuration is approved'; end if;
   select * into v_settings from public.sales_settings where company_id=p_company;
   if not found then raise exception 'Administrator must configure sales account mappings'; end if;
   if op='post' then
    perform cane_private.invoice_post_internal(p_company,v_id,(p_command->>'version')::integer,p_key);
   elsif op='cancel' then
    if v_invoice.state<>'posted' then raise exception 'Only posted invoices can be cancelled'; end if;
    if exists(select 1 from public.sales_credit_notes where company_id=p_company and invoice_id=v_id and reversal_id is null) then raise exception 'Reverse credit notes before cancelling this invoice';end if;
    if exists(select 1 from public.sales_receipts where company_id=p_company and invoice_id=v_id and reversal_id is null) then raise exception 'Reverse all receipts before cancelling this invoice'; end if;
    if (p_command->>'date')::date<v_invoice.invoice_date then raise exception 'Reversal cannot predate the invoice'; end if;
    v_journal:=cane_private.reverse_journal_core(p_company,v_invoice.journal_id,p_key,(p_command->>'date')::date,p_command->>'reason');
    update public.sales_invoices set state='cancelled',reversal_id=v_journal,version=version+1 where company_id=p_company and id=v_id;
   else
    if jsonb_typeof(p_command->'amount') is distinct from 'string' then raise exception 'Amount must be a decimal string';end if;
    perform cane_private.receipt_post_internal(p_company,v_id,v_invoice.id,p_key,(p_command->>'date')::date,p_command->>'amount',p_command->>'method',p_command->>'reference');
   end if;
  end if;
 elsif op='reverse_receipt' then
  if not exists(select 1 from public.companies where id=p_company and environment='development') then raise exception 'Posting is development-only until tax configuration is approved'; end if;
  select * into v_receipt from public.sales_receipts where company_id=p_company and id=v_id and reversal_id is null;
  if not found then raise exception 'Active receipt not found'; end if;
  if (p_command->>'date')::date<v_receipt.receipt_date then raise exception 'Reversal cannot predate the receipt'; end if;
  v_journal:=cane_private.reverse_journal_core(p_company,v_receipt.journal_id,p_key,(p_command->>'date')::date,p_command->>'reason');
  update public.sales_receipts set reversal_id=v_journal where company_id=p_company and id=v_id;
 else raise exception 'Unknown sales action';
 end if;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'sales.'||op,v_id,jsonb_build_object('request_key',p_key));
 insert into cane_private.sales_requests values(p_company,p_key,p_command,v_id);
 return v_id;
end $$;

create or replace function cane_private.sales_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare v_id uuid;v_invoice public.sales_invoices%rowtype;s public.operation_settings%rowtype;e public.operation_events%rowtype;v_input jsonb;v_stock jsonb;v_moves jsonb:='[]';v_total numeric:=0;v_cost numeric;v_item uuid;v_journal uuid;v_date date;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant','sales']) then raise exception 'Not authorized';end if;
 perform 1 from public.companies where id=p_company for update;
 v_id:=cane_private.sales_command_base(p_company,p_key,p_command);
 if p_command->>'action'='post' then perform cane_private.invoice_stock_internal(p_company,v_id);
 elsif p_command->>'action'='cancel' then
  select * into e from public.operation_events where company_id=p_company and kind='sale' and document_id=v_id and reversal_id is null;
  if found then
   v_date:=(p_command->>'date')::date;perform cane_private.stock_date(p_company,v_date);
   for v_input in select value from jsonb_array_elements(e.detail->'consumed') loop
    update public.stock_lots set remaining=remaining+(v_input->>'quantity')::numeric,remaining_value=remaining_value+(v_input->>'cost')::numeric where company_id=p_company and id=(v_input->>'lot_id')::uuid;
   end loop;
   v_journal:=cane_private.operation_reverse(p_company,e.journal_id,v_date,p_command->>'reason');update public.operation_events set reversal_id=v_journal where company_id=p_company and id=e.id;
  end if;
 end if;return v_id;
end $$;

create or replace function cane_private.reverse_journal(p_company uuid,p_journal uuid,p_key uuid,p_date date,p_reason text) returns uuid language plpgsql security definer set search_path='' as $$ begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Not authorized';end if;
 perform 1 from public.companies where id=p_company for update;
 if exists(select 1 from public.sales_invoices where company_id=p_company and journal_id=p_journal) or exists(select 1 from public.sales_receipts where company_id=p_company and journal_id=p_journal) or exists(select 1 from public.operation_events where company_id=p_company and journal_id=p_journal) then raise exception 'Use the sales workspace or operations workspace for linked reversals';end if;
 if exists(select 1 from public.sales_credit_notes where company_id=p_company and journal_id=p_journal) then raise exception 'Use credit note correction to reverse this journal';end if;
 return cane_private.reverse_journal_core(p_company,p_journal,p_key,p_date,p_reason);end $$;
create function cane_private.sales_extra_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare op text:=p_command->>'action';v_id uuid:=(p_command->>'id')::uuid;old_req cane_private.sales_extra_requests;i public.sales_invoices;c public.sales_credit_notes;s public.sales_schedules;m public.sales_settings;
 v_amount numeric;v_paid numeric;v_credit numeric;v_due numeric;v_tendered numeric;v_change numeric;j uuid;v_result uuid;v_date date;v_next date;v_month date;v_lines jsonb:='[]';l jsonb;v_seen uuid[]:='{}';v_n integer;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant','sales']) then raise exception 'Not authorized';end if;
 if op in ('credit','reverse_credit') and not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Finance access required for credit notes';end if;
 if p_key is null or v_id is null or op is null or octet_length(p_command::text)>200000 then raise exception 'Invalid sales workflow command';end if;
 perform 1 from public.companies where id=p_company for update;
 select * into old_req from cane_private.sales_extra_requests where company_id=p_company and key=p_key;
 if found then if old_req.request<>p_command then raise exception 'Retry key conflicts';end if;return old_req.result;end if;
 v_result:=v_id;
 if op='checkout' then
  if not exists(select 1 from public.companies where id=p_company and environment='development') then raise exception 'Checkout is development-only until tax configuration is approved';end if;
  if not exists(select 1 from public.operation_settings where company_id=p_company) then raise exception 'Configure stock control before POS checkout';end if;
  v_date:=(p_command->>'date')::date;if v_date is distinct from current_date then raise exception 'Checkout must use today''s actual date';end if;
  if jsonb_typeof(p_command->'expected_total') is distinct from 'string' or coalesce(p_command->>'expected_total','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' or jsonb_typeof(p_command->'tendered') is distinct from 'string' or coalesce(p_command->>'tendered','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Expected total and received amount must be exact decimal strings';end if;
  if jsonb_typeof(p_command->'lines') is distinct from 'array' then raise exception 'Cart lines required';end if;
  for l in select value from jsonb_array_elements(p_command->'lines') loop
   if (l->>'product_id')::uuid=any(v_seen) then raise exception 'Each cart product must appear once';end if;v_seen:=array_append(v_seen,(l->>'product_id')::uuid);
  end loop;
  v_result:=(p_command->>'invoice_id')::uuid;if v_result is null or nullif(p_command->>'receipt_id','') is null then raise exception 'Invoice and receipt IDs required';end if;
  perform cane_private.sales_command_base(p_company,gen_random_uuid(),jsonb_build_object('action','draft','id',v_result,'version',0,'customer_id',p_command->>'customer_id','date',v_date,'due_date',v_date,'notes','Development POS · '||coalesce(p_command->>'reference',''),'pricing',coalesce(p_command->>'pricing','retail'),'lines',p_command->'lines'));
  select * into i from public.sales_invoices where company_id=p_company and id=v_result;
  if i.total<>(p_command->>'expected_total')::numeric then raise exception 'Cart price changed; refresh and review the total before recording payment';end if;
  v_tendered:=(p_command->>'tendered')::numeric;v_change:=v_tendered-i.total;
  if v_change<0 or (p_command->>'method'<>'cash' and v_change<>0) then raise exception 'Received amount must cover the total; only cash can include change';end if;
  perform cane_private.invoice_post_internal(p_company,v_result,i.version,gen_random_uuid());
  perform cane_private.invoice_stock_internal(p_company,v_result);
  perform cane_private.receipt_post_internal(p_company,(p_command->>'receipt_id')::uuid,v_result,gen_random_uuid(),v_date,i.total::text,p_command->>'method',p_command->>'reference');
  insert into public.pos_sales(id,company_id,invoice_id,receipt_id,date,method,tendered,change,cashier,reference) values(v_id,p_company,v_result,(p_command->>'receipt_id')::uuid,v_date,p_command->>'method',v_tendered,v_change,auth.uid(),trim(p_command->>'reference'));
 elsif op='credit' then
  if not exists(select 1 from public.companies where id=p_company and environment='development') then raise exception 'Credit notes are development-only until tax configuration is approved';end if;
  select * into i from public.sales_invoices where company_id=p_company and id=(p_command->>'invoice_id')::uuid and state='posted';if not found then raise exception 'Posted company invoice required';end if;
  v_date:=(p_command->>'date')::date;if v_date is null or not isfinite(v_date) or v_date<i.invoice_date or v_date>current_date then raise exception 'Use an actual credit date on or after the invoice';end if;
  if jsonb_typeof(p_command->'amount') is distinct from 'string' or coalesce(p_command->>'amount','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' or jsonb_typeof(p_command->'expected_due') is distinct from 'string' or coalesce(p_command->>'expected_due','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Credit and reviewed balance must be exact decimal strings';end if;
  select coalesce(sum(amount),0) into v_paid from public.sales_receipts where company_id=p_company and invoice_id=i.id and reversal_id is null;
  select coalesce(sum(amount),0) into v_credit from public.sales_credit_notes where company_id=p_company and invoice_id=i.id and reversal_id is null;
  v_due:=i.total-v_paid-v_credit;v_amount:=(p_command->>'amount')::numeric;
  if v_due<>(p_command->>'expected_due')::numeric then raise exception 'Invoice balance changed; reload and review before crediting';end if;
  if v_amount<=0 or v_amount>v_due then raise exception 'Credit exceeds the unpaid balance or is zero; customer refunds are not supported';end if;
  if length(trim(coalesce(p_command->>'reason',''))) not between 3 and 500 then raise exception 'Explain the credit allowance (3–500 characters)';end if;
  select * into m from public.sales_settings where company_id=p_company;
  j:=cane_private.post_internal(p_company,p_key,v_date,'DEV-CN-'||v_id::text,'Development credit allowance: '||left(trim(p_command->>'reason'),400),jsonb_build_array(jsonb_build_object('account_id',m.revenue,'debit',v_amount::text,'credit','0'),jsonb_build_object('account_id',m.receivable,'debit','0','credit',v_amount::text)),null);
  insert into public.sales_credit_notes(id,company_id,invoice_id,date,reference,reason,amount,journal_id) values(v_id,p_company,i.id,v_date,trim(p_command->>'reference'),trim(p_command->>'reason'),v_amount,j);
 elsif op='reverse_credit' then
  if not exists(select 1 from public.companies where id=p_company and environment='development') then raise exception 'Credit corrections are development-only';end if;
  select * into c from public.sales_credit_notes where company_id=p_company and id=v_id and reversal_id is null;if not found then raise exception 'Unreversed company credit note required';end if;
  v_date:=(p_command->>'date')::date;if v_date is null or not isfinite(v_date) or v_date<c.date or v_date>current_date then raise exception 'Use an actual reversal date on or after the credit';end if;
  j:=cane_private.operation_reverse(p_company,c.journal_id,v_date,p_command->>'reason');
  update public.sales_credit_notes set reversal_id=j where company_id=p_company and id=v_id;
 elsif op='schedule_save' then
  if exists(select 1 from public.sales_schedules where id=v_id and company_id<>p_company) then raise exception 'Schedule ID unavailable';end if;
  select * into s from public.sales_schedules where company_id=p_company and id=v_id;
  if (s.id is null and (p_command->>'version')::integer is distinct from 0) or (s.id is not null and s.version is distinct from (p_command->>'version')::integer) then raise exception 'Schedule changed; reload';end if;
  if not exists(select 1 from public.customers where company_id=p_company and id=(p_command->>'customer_id')::uuid and active) then raise exception 'Active company customer required';end if;
  if coalesce(p_command->>'pricing','') not in ('retail','wholesale') then raise exception 'Choose retail or wholesale pricing';end if;
  if jsonb_typeof(p_command->'lines') is distinct from 'array' or jsonb_array_length(p_command->'lines') not between 1 and 50 then raise exception 'Use 1–50 recurring product lines';end if;
  for l in select value from jsonb_array_elements(p_command->'lines') loop
   perform cane_private.unit_price(p_company,(l->>'product_id')::uuid,p_command->>'pricing');
   if coalesce(l->>'quantity','') !~ '^[1-9][0-9]{0,5}$' or (l->>'product_id')::uuid=any(v_seen) then raise exception 'Use whole recurring quantities and each product once';end if;v_seen:=array_append(v_seen,(l->>'product_id')::uuid);
   v_lines:=v_lines||jsonb_build_array(jsonb_build_object('product_id',l->>'product_id','quantity',l->>'quantity'));
  end loop;
  v_date:=(p_command->>'starts_on')::date;
  if s.id is not null and exists(select 1 from public.sales_schedule_occurrences where company_id=p_company and schedule_id=v_id) and (s.starts_on is distinct from v_date or s.interval_months is distinct from (p_command->>'interval_months')::integer) then raise exception 'Used schedule cadence is immutable; create a replacement schedule';end if;
  v_next:=case when s.id is null then v_date else s.next_date end;
  if s.id is not null and not exists(select 1 from public.sales_schedule_occurrences where company_id=p_company and schedule_id=v_id) then v_next:=v_date;end if;
  insert into public.sales_schedules(id,company_id,name,customer_id,pricing,lines,starts_on,next_date,ends_on,interval_months,anchor_day,terms_days,active)
   values(v_id,p_company,trim(p_command->>'name'),(p_command->>'customer_id')::uuid,p_command->>'pricing',v_lines,v_date,v_next,nullif(p_command->>'ends_on','')::date,(p_command->>'interval_months')::integer,extract(day from v_date)::integer,(p_command->>'terms_days')::integer,(p_command->>'active')::boolean)
   on conflict(id) do update set name=excluded.name,customer_id=excluded.customer_id,pricing=excluded.pricing,lines=excluded.lines,starts_on=excluded.starts_on,next_date=excluded.next_date,ends_on=excluded.ends_on,interval_months=excluded.interval_months,anchor_day=excluded.anchor_day,terms_days=excluded.terms_days,active=excluded.active,version=sales_schedules.version+1 where sales_schedules.company_id=p_company;
  get diagnostics v_n=row_count;if v_n<>1 then raise exception 'Schedule ID unavailable';end if;
 elsif op='schedule_generate' then
  select * into s from public.sales_schedules where company_id=p_company and id=v_id;
  if not found or s.version is distinct from (p_command->>'version')::integer then raise exception 'Schedule changed; reload';end if;
  if not s.active or s.next_date>current_date or (s.ends_on is not null and s.next_date>s.ends_on) then raise exception 'No due active occurrence to generate';end if;
  v_result:=(p_command->>'invoice_id')::uuid;if v_result is null then raise exception 'Draft invoice ID required';end if;
  perform cane_private.sales_command_base(p_company,gen_random_uuid(),jsonb_build_object('action','draft','id',v_result,'version',0,'customer_id',s.customer_id,'date',s.next_date,'due_date',s.next_date+s.terms_days,'pricing',s.pricing,'notes','Recurring draft · '||s.name,'lines',s.lines));
  insert into public.sales_schedule_occurrences(company_id,schedule_id,date,invoice_id) values(p_company,v_id,s.next_date,v_result);
  v_month:=(date_trunc('month',s.next_date)+make_interval(months=>s.interval_months))::date;
  v_next:=v_month+(least(s.anchor_day,extract(day from(v_month+interval '1 month - 1 day'))::integer)-1);
  update public.sales_schedules set next_date=v_next,active=case when ends_on is not null and v_next>ends_on then false else active end,version=version+1 where company_id=p_company and id=v_id;
 else raise exception 'Unknown sales workflow action';end if;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'sales_extra.'||op,v_id,jsonb_build_object('request_key',p_key,'result_id',v_result));
 insert into cane_private.sales_extra_requests values(p_company,p_key,p_command,v_result);return v_result;
end;$$;
create function public.sales_extra_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language sql security invoker set search_path='' as $$select cane_private.sales_extra_command(p_company,p_key,p_command)$$;
revoke all on function cane_private.protect_sales_extension(),cane_private.unit_price(uuid,uuid,text),cane_private.invoice_post_internal(uuid,uuid,integer,uuid),cane_private.invoice_stock_internal(uuid,uuid),cane_private.receipt_post_internal(uuid,uuid,uuid,uuid,date,text,text,text) from public,anon,authenticated;
revoke all on function cane_private.sales_extra_command(uuid,uuid,jsonb),public.sales_extra_command(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function cane_private.sales_extra_command(uuid,uuid,jsonb),public.sales_extra_command(uuid,uuid,jsonb) to authenticated;

create or replace function cane_private.planning_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare v_id uuid:=(p_command->>'id')::uuid;v_kind text:=p_command->>'kind';v_action text:=p_command->>'action';v_pricing text:=coalesce(p_command->>'pricing','retail');d public.business_documents;old_req cane_private.planning_requests;
 v_date date;v_until date;v_party uuid;v_party_snapshot jsonb;v_recipe public.recipes;v_product public.products;v_item public.stock_items;
 v_line jsonb;v_lines jsonb:='[]';v_total numeric:=0;v_qty numeric;v_cost numeric;v_quantity numeric;v_seen uuid[]:='{}';v_result uuid;v_account public.accounts;v_command jsonb;v_changed integer;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant','sales','production']) then raise exception 'Not authorized';end if;
 if p_key is null or v_id is null or v_kind is null or v_action is null or octet_length(p_command::text)>200000 then raise exception 'Invalid planning command';end if;
 if not cane_private.has_role(p_company,array['administrator','accountant']) and not(v_kind='quotation' and cane_private.has_role(p_company,array['sales'])) and not(v_kind='production_order' and cane_private.has_role(p_company,array['production'])) then raise exception 'Document role not authorized';end if;
 perform 1 from public.companies where id=p_company for update;
 select * into old_req from cane_private.planning_requests where company_id=p_company and key=p_key;
 if found then if old_req.request<>p_command then raise exception 'Retry key conflicts';end if;return old_req.result;end if;
 if exists(select 1 from public.business_documents where id=v_id and company_id<>p_company) then raise exception 'Document ID unavailable';end if;
 select * into d from public.business_documents where id=v_id and company_id=p_company;
 if d.id is not null and (d.kind<>v_kind or d.version is distinct from (p_command->>'version')::integer) then raise exception 'Document changed; reload';end if;
 if v_action='save' then
  if v_pricing not in ('retail','wholesale') then raise exception 'Choose retail or wholesale pricing';end if;
  if d.id is not null and d.state<>'draft' then raise exception 'Only drafts can be edited';end if;
  if d.id is null and (p_command->>'version')::integer is distinct from 0 then raise exception 'New document version must be zero';end if;
  v_date:=(p_command->>'date')::date;v_until:=(p_command->>'valid_until')::date;v_party:=nullif(p_command->>'party_id','')::uuid;
  if v_kind in ('quotation','purchase_order','budget') then
   if jsonb_typeof(p_command->'lines') is distinct from 'array' or jsonb_array_length(p_command->'lines') not between 1 and 40 then raise exception 'Use 1–40 document lines';end if;
   if v_kind='quotation' then select to_jsonb(c)-'company_id' into v_party_snapshot from public.customers c where c.company_id=p_company and c.id=v_party and c.active;
   elsif v_kind='purchase_order' then select to_jsonb(s)-'company_id' into v_party_snapshot from public.suppliers s where s.company_id=p_company and s.id=v_party and s.active;end if;
   if v_kind<>'budget' and v_party_snapshot is null then raise exception 'Active company customer or supplier required';end if;
   for v_line in select value from jsonb_array_elements(p_command->'lines') loop
    if v_kind='quotation' then
     select * into v_product from public.products where company_id=p_company and id=(v_line->>'product_id')::uuid and active;
     if not found or coalesce(v_line->>'quantity','') !~ '^[1-9][0-9]{0,5}$' then raise exception 'Active product and whole bottle quantity required';end if;
     if v_product.id=any(v_seen) then raise exception 'Each product must appear once';end if;v_seen:=array_append(v_seen,v_product.id);
     v_cost:=cane_private.unit_price(p_company,v_product.id,v_pricing)*(v_line->>'quantity')::numeric;
     v_lines:=v_lines||jsonb_build_array(jsonb_build_object('product_id',v_product.id,'name',v_product.name,'quantity',v_line->>'quantity','unit_price',cane_private.unit_price(p_company,v_product.id,v_pricing)::text,'amount',v_cost::text));
    elsif v_kind='purchase_order' then
     select * into v_item from public.stock_items where company_id=p_company and id=(v_line->>'item_id')::uuid and active;
     if not found or jsonb_typeof(v_line->'quantity') is distinct from 'string' or jsonb_typeof(v_line->'unit_cost') is distinct from 'string' or coalesce(v_line->>'quantity','') !~ '^(0|[1-9][0-9]{0,9})(\.[0-9]{1,4})?$' or coalesce(v_line->>'unit_cost','') !~ '^(0|[1-9][0-9]{0,9})(\.[0-9]{1,4})?$' then raise exception 'Active item and exact quantity/cost required';end if;
     v_qty:=(v_line->>'quantity')::numeric;v_cost:=round(v_qty*(v_line->>'unit_cost')::numeric,4);
     if v_qty<=0 or v_cost<=0 or (v_item.unit='piece' and v_qty<>trunc(v_qty)) then raise exception 'Positive quantity and cost required; pieces must be whole';end if;
     if v_item.id=any(v_seen) then raise exception 'Each item must appear once';end if;v_seen:=array_append(v_seen,v_item.id);
     v_lines:=v_lines||jsonb_build_array(jsonb_build_object('item_id',v_item.id,'name',v_item.name,'quantity',v_qty::text,'unit_cost',v_line->>'unit_cost','amount',v_cost::text));
    else
     select * into v_account from public.accounts where company_id=p_company and id=(v_line->>'account_id')::uuid and active and kind in ('Revenue','Expense');
     if not found or jsonb_typeof(v_line->'amount') is distinct from 'string' or coalesce(v_line->>'amount','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Active income/expense account and exact budget amount required';end if;
     if v_account.id=any(v_seen) then raise exception 'Each budget account must appear once';end if;v_seen:=array_append(v_seen,v_account.id);v_cost:=(v_line->>'amount')::numeric;
     v_lines:=v_lines||jsonb_build_array(jsonb_build_object('account_id',v_account.id,'name',v_account.name,'kind',v_account.kind,'amount',v_cost::text));
    end if;
    v_total:=v_total+v_cost;
   end loop;
  elsif v_kind='production_order' then
   select * into v_recipe from public.recipes where company_id=p_company and id=(p_command->>'recipe_id')::uuid and active;
   if not found or coalesce(p_command->>'quantity','') !~ '^[1-9][0-9]{0,5}$' then raise exception 'Active recipe and whole planned bottle quantity required';end if;
   v_quantity:=(p_command->>'quantity')::numeric;v_total:=null;v_party:=null;
  else raise exception 'Unknown document kind';end if;
  insert into public.business_documents(id,company_id,kind,reference,date,valid_until,party_id,party_snapshot,recipe_id,recipe_snapshot,quantity,lines,total,notes,pricing)
   values(v_id,p_company,v_kind,trim(p_command->>'reference'),v_date,v_until,v_party,v_party_snapshot,v_recipe.id,case when v_recipe.id is not null then to_jsonb(v_recipe)-'company_id' else null end,v_quantity,v_lines,v_total,coalesce(p_command->>'notes',''),v_pricing)
   on conflict(id) do update set reference=excluded.reference,date=excluded.date,valid_until=excluded.valid_until,party_id=excluded.party_id,party_snapshot=excluded.party_snapshot,recipe_id=excluded.recipe_id,recipe_snapshot=excluded.recipe_snapshot,quantity=excluded.quantity,lines=excluded.lines,total=excluded.total,notes=excluded.notes,pricing=excluded.pricing,version=business_documents.version+1 where business_documents.company_id=p_company;
  get diagnostics v_changed=row_count;if v_changed<>1 then raise exception 'Document ID unavailable';end if;
 elsif v_action='issue' then
  if d.id is null or d.state<>'draft' then raise exception 'Saved draft required';end if;
  update public.business_documents set state='issued',version=version+1 where id=v_id;
 elsif v_action='cancel' then
  if d.id is null or d.state not in ('draft','issued') or length(trim(coalesce(p_command->>'reason','')))<3 then raise exception 'Reason and unconverted document required';end if;
  update public.business_documents set state='cancelled',version=version+1 where id=v_id;
 elsif v_action='convert' then
  if d.id is null or d.state<>'issued' or d.kind='budget' then raise exception 'Issued order or quotation required';end if;
  v_result:=(p_command->>'result_id')::uuid;if v_result is null then raise exception 'Conversion result ID required';end if;
  if v_kind='quotation' then
   if d.valid_until<current_date then raise exception 'Quotation expired; issue a reviewed replacement';end if;
   if exists(select 1 from jsonb_array_elements(d.lines) l left join public.products p on p.company_id=p_company and p.id=(l->>'product_id')::uuid where p.id is null or not p.active or (case d.pricing when 'wholesale' then p.wholesale_price else p.price end) is distinct from (l->>'unit_price')::numeric) then raise exception 'Quoted product or price changed; issue a reviewed replacement';end if;
   perform cane_private.sales_command(p_company,p_key,jsonb_build_object('action','draft','id',v_result,'version',0,'customer_id',d.party_id,'date',p_command->>'date','due_date',p_command->>'due_date','notes','Quotation '||d.reference,'pricing',d.pricing,'lines',d.lines));
  elsif v_kind='purchase_order' then
   if jsonb_typeof(p_command->'lines') is distinct from 'array' or jsonb_array_length(p_command->'lines')<>jsonb_array_length(d.lines) then raise exception 'Receive every order line once; partial receiving is not supported';end if;
   for v_line in select value from jsonb_array_elements(p_command->'lines') loop
    if (select count(*) from jsonb_array_elements(p_command->'lines') x where x->>'item_id'=v_line->>'item_id')<>1 or not exists(select 1 from jsonb_array_elements(d.lines) x where x->>'item_id'=v_line->>'item_id' and (x->>'quantity')::numeric=(v_line->>'quantity')::numeric) then raise exception 'Received items and quantities must equal the full issued order';end if;
    if exists(select 1 from jsonb_array_elements(d.lines) x where x->>'item_id'=v_line->>'item_id' and (x->>'unit_cost')::numeric<>(v_line->>'unit_cost')::numeric) and length(trim(coalesce(p_command->>'notes','')))<3 then raise exception 'Explain actual purchase cost variance';end if;
   end loop;
   perform cane_private.operation_command(p_company,p_key,jsonb_build_object('action','purchase','id',v_result,'date',p_command->>'date','due_date',p_command->>'due_date','reference',p_command->>'reference','supplier_id',d.party_id,'notes','Purchase order '||d.reference||' '||coalesce(p_command->>'notes',''),'lines',p_command->'lines'));
  else
   if coalesce(p_command->>'output_quantity','')<>trunc(d.quantity)::text then raise exception 'Complete the planned quantity; split orders before issue if needed';end if;
   perform cane_private.operation_command(p_company,p_key,jsonb_build_object('action','production','id',v_result,'date',p_command->>'date','reference',p_command->>'reference','recipe_id',d.recipe_id,'recipe_version',(d.recipe_snapshot->>'version')::integer,'output_quantity',p_command->>'output_quantity','lot',p_command->>'lot','expiry',p_command->>'expiry','inputs',p_command->'inputs','notes',p_command->>'notes'));
  end if;
  update public.business_documents set state='converted',converted_id=v_result,version=version+1 where id=v_id;
 else raise exception 'Unknown planning action';end if;
 v_result:=coalesce(v_result,v_id);
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'planning.'||v_kind||'.'||v_action,v_id,jsonb_build_object('request_key',p_key,'result_id',v_result,'reason',p_command->>'reason'));
 insert into cane_private.planning_requests values(p_company,p_key,p_command,v_result);return v_result;
end; $$;



create or replace function cane_private.sales_snapshot_base(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_result jsonb; begin
 if not cane_private.has_role(p_company,array['administrator','accountant','sales']) then raise exception 'Not authorized'; end if;
 if (select count(*) from public.customers where company_id=p_company)>1000 or (select count(*) from public.products where company_id=p_company)>1000
 or (select count(*) from public.sales_invoices where company_id=p_company)>1000 or (select count(*) from public.sales_receipts where company_id=p_company)>5000 then raise exception 'Sales workspace limit reached; paginated reporting required'; end if;
 select jsonb_build_object(
 'customers',coalesce((select jsonb_agg(to_jsonb(c)-'company_id' order by c.name,c.id) from public.customers c where c.company_id=p_company),'[]'),
 'products',coalesce((select jsonb_agg((to_jsonb(p)-array['company_id','price','wholesale_price'])||jsonb_build_object('price',p.price::text,'wholesale_price',p.wholesale_price::text) order by p.name,p.size_ml,p.id) from public.products p where p.company_id=p_company),'[]'),
 'invoices',coalesce((select jsonb_agg((to_jsonb(i)-array['company_id','total'])||jsonb_build_object('total',i.total::text,'credited',coalesce((select sum(amount) from public.sales_credit_notes cn where cn.company_id=p_company and cn.invoice_id=i.id and cn.reversal_id is null),0)::text,'paid',coalesce((select sum(r.amount) from public.sales_receipts r where r.company_id=p_company and r.invoice_id=i.id and r.reversal_id is null),0)::text) order by i.invoice_date desc,i.id) from public.sales_invoices i where i.company_id=p_company),'[]'),
 'receipts',coalesce((select jsonb_agg((to_jsonb(r)-array['company_id','amount'])||jsonb_build_object('amount',r.amount::text) order by r.receipt_date desc,r.id) from public.sales_receipts r where r.company_id=p_company),'[]'),
 'settings',(select to_jsonb(s)-array['company_id','next_number'] from public.sales_settings s where s.company_id=p_company),
 'accounts',case when cane_private.has_role(p_company,array['administrator','accountant']) then coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'code',a.code,'name',a.name,'kind',a.kind) order by a.code) from public.accounts a where a.company_id=p_company and a.active),'[]') else '[]'::jsonb end
 ) into v_result;
 if (select count(*) from public.sales_credit_notes where company_id=p_company)>5000 or (select count(*) from public.pos_sales where company_id=p_company)>2000 or (select count(*) from public.sales_schedules where company_id=p_company)>1000 or (select count(*) from public.sales_schedule_occurrences where company_id=p_company)>5000 then raise exception 'Sales workflow limit reached; paginated reporting required';end if;
 return v_result||jsonb_build_object(
 'credits',coalesce((select jsonb_agg((to_jsonb(c)-array['company_id','amount'])||jsonb_build_object('amount',c.amount::text) order by c.date desc,c.id) from public.sales_credit_notes c where company_id=p_company),'[]'),
 'checkouts',coalesce((select jsonb_agg((to_jsonb(c)-array['company_id','tendered','change'])||jsonb_build_object('tendered',c.tendered::text,'change',c.change::text) order by c.date desc,c.id) from public.pos_sales c where company_id=p_company),'[]'),
 'schedules',coalesce((select jsonb_agg(to_jsonb(s)-'company_id' order by s.next_date,s.id) from public.sales_schedules s where company_id=p_company),'[]'),
 'occurrences',coalesce((select jsonb_agg(to_jsonb(o)-'company_id' order by o.date desc,o.schedule_id) from public.sales_schedule_occurrences o where company_id=p_company),'[]'));
end $$;


create or replace function cane_private.company_export(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_result jsonb:='{}';v_table text;v_rows jsonb;v_expr text;v_schema text;v_count bigint;
begin
 if not cane_private.has_role(p_company,array['administrator']) then raise exception 'Administrator required for company export';end if;
 foreach v_table in array array['companies','accounts','fiscal_periods','journals','journal_lines','customers','products','sales_settings','sales_invoices','sales_receipts','sales_credit_notes','pos_sales','sales_schedules','sales_schedule_occurrences','suppliers','stock_items','operation_settings','recipes','operation_events','stock_lots','company_profiles','bank_reconciliations','receipt_attachments','business_documents','audit_events','sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests'] loop
  v_schema:=case when v_table in ('sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests') then 'cane_private' else 'public' end;
  execute format('select count(*) from %I.%I where %I=$1',v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_count using p_company;
  if v_count>50000 then raise exception 'Company export table limit exceeded; use a managed database backup';end if;
  select 'to_jsonb(t)'||coalesce(string_agg(format(' || jsonb_build_object(%L,t.%I::text)',column_name,column_name),''),'') into v_expr from information_schema.columns where table_schema=v_schema and table_name=v_table and data_type='numeric';
  execute format('select coalesce(jsonb_agg(%s),''[]''::jsonb) from %I.%I t where %I=$1',v_expr,v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_rows using p_company;
  v_result:=v_result||jsonb_build_object(v_table,v_rows);
 end loop;
 return jsonb_build_object('format','caneflow-company-v1','company_id',p_company,'schema_version','sales_completion_v2','exported_at',now(),'tables',v_result);
end; $$;

commit;
