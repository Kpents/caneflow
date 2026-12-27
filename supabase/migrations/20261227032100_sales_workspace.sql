-- Development sales subledger. No statutory tax assumptions or stock movements.
begin;
create table public.customers (
 id uuid primary key, company_id uuid not null references public.companies(id),
 name text not null check(length(trim(name)) between 1 and 150),
 email text not null default '' check(length(email)<=254), phone text not null default '' check(length(phone)<=50),
 address text not null default '' check(length(address)<=500), active boolean not null default true,
 version integer not null default 1, unique(company_id,id)
);
create table public.products (
 id uuid primary key, company_id uuid not null references public.companies(id),
 sku text not null check(sku ~ '^[A-Z0-9-]{1,40}$'), name text not null check(length(trim(name)) between 1 and 150),
 size_ml integer not null check(size_ml between 1 and 100000),
 price numeric(20,4) not null check(price>0), active boolean not null default false,
 source text not null default '' check(length(source)<=300), version integer not null default 1,
 unique(company_id,id),unique(company_id,sku)
);
create table public.sales_settings (
 company_id uuid primary key references public.companies(id), next_number bigint not null default 1,
 receivable uuid, revenue uuid, cash uuid, bank uuid, mobile_money uuid,
 foreign key(company_id,receivable) references public.accounts(company_id,id),
 foreign key(company_id,revenue) references public.accounts(company_id,id),
 foreign key(company_id,cash) references public.accounts(company_id,id),
 foreign key(company_id,bank) references public.accounts(company_id,id),
 foreign key(company_id,mobile_money) references public.accounts(company_id,id)
);
create index sales_settings_receivable on public.sales_settings(company_id,receivable);
create index sales_settings_revenue on public.sales_settings(company_id,revenue);
create index sales_settings_cash on public.sales_settings(company_id,cash);
create index sales_settings_bank on public.sales_settings(company_id,bank);
create index sales_settings_mobile on public.sales_settings(company_id,mobile_money);
create table public.sales_invoices (
 id uuid primary key, company_id uuid not null references public.companies(id), customer_id uuid not null,
 invoice_date date not null check(isfinite(invoice_date)), due_date date not null check(isfinite(due_date) and due_date>=invoice_date),
 notes text not null check(length(notes)<=500), lines jsonb not null,
 total numeric(20,4) not null check(total>0), customer_snapshot jsonb not null,
 state text not null default 'draft' check(state in ('draft','posted','cancelled')),
 number text, journal_id uuid, reversal_id uuid, version integer not null default 1,
 unique(company_id,id),unique(company_id,number),unique(company_id,journal_id),unique(company_id,reversal_id),
 foreign key(company_id,customer_id) references public.customers(company_id,id),
 foreign key(company_id,journal_id) references public.journals(company_id,id),
 foreign key(company_id,reversal_id) references public.journals(company_id,id)
);
create index invoices_customer on public.sales_invoices(company_id,customer_id);
create table public.sales_receipts (
 id uuid primary key, company_id uuid not null references public.companies(id), invoice_id uuid not null,
 amount numeric(20,4) not null check(amount>0), receipt_date date not null check(isfinite(receipt_date)),
 method text not null check(method in ('cash','bank','mobile_money')),
 reference text not null check(length(trim(reference)) between 1 and 80), journal_id uuid not null, reversal_id uuid,
 unique(company_id,id),unique(company_id,reference),unique(company_id,journal_id),unique(company_id,reversal_id),
 foreign key(company_id,invoice_id) references public.sales_invoices(company_id,id),
 foreign key(company_id,journal_id) references public.journals(company_id,id),
 foreign key(company_id,reversal_id) references public.journals(company_id,id)
);
create index receipts_invoice on public.sales_receipts(company_id,invoice_id);
-- Private command log supports exact replay after a lost network response.
create table cane_private.sales_requests (
 company_id uuid not null references public.companies(id), key uuid not null,
 request jsonb not null, result uuid not null, primary key(company_id,key)
);
alter table cane_private.sales_requests enable row level security;
revoke all on cane_private.sales_requests from public,anon,authenticated;
do $$ declare t text; begin
 foreach t in array array['customers','products','sales_settings','sales_invoices','sales_receipts'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public,anon,authenticated',t);
  execute format('grant select on public.%I to authenticated',t);
  execute format('create policy sales_read on public.%I for select to authenticated using(cane_private.has_role(company_id,array[''administrator'',''accountant'',''sales'']))',t);
 end loop;
end $$;

-- Posted invoice facts and receipts cannot be rewritten by application code.
create function cane_private.protect_sales() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='DELETE' then raise exception 'Sales history cannot be deleted'; end if;
 if tg_table_name='sales_invoices' then
 if old.state<>'draft' and
  (to_jsonb(new)-array['state','reversal_id','version'])<>(to_jsonb(old)-array['state','reversal_id','version']) then
  raise exception 'Posted invoice facts are immutable'; end if;
 elsif tg_table_name='sales_receipts' then
 if
  (to_jsonb(new)-'reversal_id')<>(to_jsonb(old)-'reversal_id') then raise exception 'Receipt facts are immutable'; end if;
 end if;
 return new;
end $$;
create trigger invoice_history before update or delete on public.sales_invoices for each row execute function cane_private.protect_sales();
create trigger receipt_history before update or delete on public.sales_receipts for each row execute function cane_private.protect_sales();
revoke all on function cane_private.protect_sales() from public,anon,authenticated;

-- Protect the subledger against reversing its linked journals in the general ledger.
alter function cane_private.reverse_journal(uuid,uuid,uuid,date,text) rename to reverse_journal_core;
revoke all on function cane_private.reverse_journal_core(uuid,uuid,uuid,date,text) from public,anon,authenticated;
create function cane_private.reverse_journal(p_company uuid,p_journal uuid,p_key uuid,p_date date,p_reason text)
returns uuid language plpgsql security definer set search_path='' as $$ begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Not authorized'; end if;
 perform 1 from public.companies where id=p_company for update;
 if exists(select 1 from public.sales_invoices where company_id=p_company and journal_id=p_journal)
 or exists(select 1 from public.sales_receipts where company_id=p_company and journal_id=p_journal) then
  raise exception 'Use the sales workspace to reverse a linked invoice or receipt'; end if;
 return cane_private.reverse_journal_core(p_company,p_journal,p_key,p_date,p_reason);
end $$;
-- Rebind the invoker wrapper after the underlying function rename.
create or replace function public.reverse_journal(p_company uuid,p_journal uuid,p_key uuid,p_date date,p_reason text)
returns uuid language sql security invoker set search_path='' as $$ select cane_private.reverse_journal(p_company,p_journal,p_key,p_date,p_reason); $$;
revoke all on function cane_private.reverse_journal(uuid,uuid,uuid,date,text) from public,anon;
grant execute on function cane_private.reverse_journal(uuid,uuid,uuid,date,text) to authenticated;

create function cane_private.sales_command(p_company uuid,p_key uuid,p_command jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare op text:=p_command->>'action'; v_id uuid:=(p_command->>'id')::uuid; v_request cane_private.sales_requests%rowtype;
 v_customer public.customers%rowtype; v_product public.products%rowtype; v_invoice public.sales_invoices%rowtype;
 v_receipt public.sales_receipts%rowtype; v_settings public.sales_settings%rowtype;
 v_line jsonb; v_lines jsonb:='[]'; v_amount numeric; v_total numeric:=0; v_qty integer;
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
  if found then
   if v_product.version<>(p_command->>'version')::integer then raise exception 'Record changed; refresh before saving'; end if;
   update public.products set sku=upper(trim(p_command->>'sku')),name=trim(p_command->>'name'),size_ml=(p_command->>'size_ml')::integer,
    price=(p_command->>'price')::numeric,active=(p_command->>'active')::boolean,version=version+1 where company_id=p_company and id=v_id;
  else
   if coalesce((p_command->>'version')::integer,0)<>0 then raise exception 'Product not found'; end if;
   insert into public.products(id,company_id,sku,name,size_ml,price,active,source) values(v_id,p_company,upper(trim(p_command->>'sku')),trim(p_command->>'name'),(p_command->>'size_ml')::integer,(p_command->>'price')::numeric,(p_command->>'active')::boolean,coalesce(p_command->>'source',''));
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
   v_qty:=(v_line->>'quantity')::integer; v_amount:=v_product.price*v_qty; v_total:=v_total+v_amount;
   if v_total>=10000000000000000 then raise exception 'Invoice total exceeds supported precision'; end if;
   v_lines:=v_lines||jsonb_build_array(jsonb_build_object('product_id',v_product.id,'sku',v_product.sku,'name',v_product.name,'size_ml',v_product.size_ml,'quantity',v_qty::text,'price',v_product.price::text,'total',v_amount::numeric(20,4)::text));
  end loop;
  insert into public.sales_invoices(id,company_id,customer_id,invoice_date,due_date,notes,lines,total,customer_snapshot)
   values(v_id,p_company,v_customer.id,(p_command->>'date')::date,(p_command->>'due_date')::date,trim(coalesce(p_command->>'notes','')),v_lines,v_total,to_jsonb(v_customer)-array['company_id','version','active'])
   on conflict(id) do update set customer_id=excluded.customer_id,invoice_date=excluded.invoice_date,due_date=excluded.due_date,notes=excluded.notes,lines=excluded.lines,total=excluded.total,customer_snapshot=excluded.customer_snapshot,version=sales_invoices.version+1 where sales_invoices.company_id=p_company;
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
    if v_invoice.state<>'draft' or v_invoice.version<>(p_command->>'version')::integer then raise exception 'Invoice changed; refresh before posting'; end if;
    if not exists(select 1 from public.customers where company_id=p_company and id=v_invoice.customer_id and active) then raise exception 'Customer is inactive'; end if;
    for v_line in select value from jsonb_array_elements(v_invoice.lines) loop
     if not exists(select 1 from public.products where company_id=p_company and id=(v_line->>'product_id')::uuid and active and price=(v_line->>'price')::numeric) then raise exception 'Product or price changed; resave draft before posting'; end if;
    end loop;
    v_number:='DEV-INV-'||lpad(v_settings.next_number::text,greatest(6,length(v_settings.next_number::text)),'0');
    v_journal:=cane_private.post_core(p_company,p_key,v_invoice.invoice_date,v_number,'Development sales invoice',jsonb_build_array(
     jsonb_build_object('account_id',v_settings.receivable,'debit',v_invoice.total::text,'credit','0'),jsonb_build_object('account_id',v_settings.revenue,'debit','0','credit',v_invoice.total::text)),null);
    update public.sales_settings set next_number=next_number+1 where company_id=p_company;
    update public.sales_invoices set state='posted',number=v_number,journal_id=v_journal,version=version+1 where company_id=p_company and id=v_id;
   elsif op='cancel' then
    if v_invoice.state<>'posted' then raise exception 'Only posted invoices can be cancelled'; end if;
    if exists(select 1 from public.sales_receipts where company_id=p_company and invoice_id=v_id and reversal_id is null) then raise exception 'Reverse all receipts before cancelling this invoice'; end if;
    if (p_command->>'date')::date<v_invoice.invoice_date then raise exception 'Reversal cannot predate the invoice'; end if;
    v_journal:=cane_private.reverse_journal_core(p_company,v_invoice.journal_id,p_key,(p_command->>'date')::date,p_command->>'reason');
    update public.sales_invoices set state='cancelled',reversal_id=v_journal,version=version+1 where company_id=p_company and id=v_id;
   else
    if v_invoice.state<>'posted' then raise exception 'Receipt requires a posted invoice'; end if;
    if jsonb_typeof(p_command->'amount') is distinct from 'string' or coalesce(p_command->>'amount','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Amount must be a decimal string'; end if;
    v_amount:=(p_command->>'amount')::numeric;
    select coalesce(sum(amount),0) into v_total from public.sales_receipts where company_id=p_company and invoice_id=v_invoice.id and reversal_id is null;
    if v_amount<=0 or v_amount>v_invoice.total-v_total then raise exception 'Receipt exceeds the outstanding balance or is zero'; end if;
    if (p_command->>'date')::date<v_invoice.invoice_date then raise exception 'Receipt cannot predate the invoice'; end if;
    v_account:=case p_command->>'method' when 'cash' then v_settings.cash when 'bank' then v_settings.bank when 'mobile_money' then v_settings.mobile_money end;
    if v_account is null then raise exception 'Choose cash, bank or mobile money'; end if;
    v_journal:=cane_private.post_core(p_company,p_key,(p_command->>'date')::date,'DEV-RCT-'||v_id::text,'Development sales receipt',jsonb_build_array(
     jsonb_build_object('account_id',v_account,'debit',v_amount::text,'credit','0'),jsonb_build_object('account_id',v_settings.receivable,'debit','0','credit',v_amount::text)),null);
    insert into public.sales_receipts(id,company_id,invoice_id,amount,receipt_date,method,reference,journal_id) values(v_id,p_company,v_invoice.id,v_amount,(p_command->>'date')::date,p_command->>'method',trim(p_command->>'reference'),v_journal);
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
create function public.sales_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language sql security invoker set search_path='' as $$ select cane_private.sales_command(p_company,p_key,p_command); $$;
revoke all on function cane_private.sales_command(uuid,uuid,jsonb),public.sales_command(uuid,uuid,jsonb) from public,anon;
grant execute on function cane_private.sales_command(uuid,uuid,jsonb),public.sales_command(uuid,uuid,jsonb) to authenticated;

create function cane_private.sales_snapshot(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_result jsonb; begin
 if not cane_private.has_role(p_company,array['administrator','accountant','sales']) then raise exception 'Not authorized'; end if;
 if (select count(*) from public.customers where company_id=p_company)>1000 or (select count(*) from public.products where company_id=p_company)>1000
 or (select count(*) from public.sales_invoices where company_id=p_company)>1000 or (select count(*) from public.sales_receipts where company_id=p_company)>5000 then raise exception 'Sales workspace limit reached; paginated reporting required'; end if;
 select jsonb_build_object(
 'customers',coalesce((select jsonb_agg(to_jsonb(c)-'company_id' order by c.name,c.id) from public.customers c where c.company_id=p_company),'[]'),
 'products',coalesce((select jsonb_agg((to_jsonb(p)-array['company_id','price'])||jsonb_build_object('price',p.price::text) order by p.name,p.size_ml,p.id) from public.products p where p.company_id=p_company),'[]'),
 'invoices',coalesce((select jsonb_agg((to_jsonb(i)-array['company_id','total'])||jsonb_build_object('total',i.total::text,'paid',coalesce((select sum(r.amount) from public.sales_receipts r where r.company_id=p_company and r.invoice_id=i.id and r.reversal_id is null),0)::text) order by i.invoice_date desc,i.id) from public.sales_invoices i where i.company_id=p_company),'[]'),
 'receipts',coalesce((select jsonb_agg((to_jsonb(r)-array['company_id','amount'])||jsonb_build_object('amount',r.amount::text) order by r.receipt_date desc,r.id) from public.sales_receipts r where r.company_id=p_company),'[]'),
 'settings',(select to_jsonb(s)-array['company_id','next_number'] from public.sales_settings s where s.company_id=p_company),
 'accounts',case when cane_private.has_role(p_company,array['administrator','accountant']) then coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'code',a.code,'name',a.name,'kind',a.kind) order by a.code) from public.accounts a where a.company_id=p_company and a.active),'[]') else '[]'::jsonb end
 ) into v_result;
 return v_result;
end $$;
create function public.sales_snapshot(p_company uuid) returns jsonb language sql stable security invoker set search_path='' as $$ select cane_private.sales_snapshot(p_company); $$;
revoke all on function cane_private.sales_snapshot(uuid),public.sales_snapshot(uuid) from public,anon;
grant execute on function cane_private.sales_snapshot(uuid),public.sales_snapshot(uuid) to authenticated;
commit;
