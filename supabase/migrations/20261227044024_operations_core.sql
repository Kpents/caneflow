-- Internal pilot: specific-lot costs, received bills, production and stock-linked sales.
begin;
create table public.suppliers(id uuid primary key,company_id uuid not null references public.companies(id),name text not null check(length(trim(name)) between 1 and 150),phone text not null default '' check(length(phone)<=50),email text not null default '' check(length(email)<=254),address text not null default '' check(length(address)<=500),active boolean not null,version integer not null default 1,unique(company_id,id));
create table public.stock_items(id uuid primary key,company_id uuid not null references public.companies(id),sku text not null check(sku~'^[A-Z0-9-]{1,40}$'),name text not null check(length(trim(name)) between 1 and 150),kind text not null check(kind in ('raw','packaging','finished')),unit text not null check(unit in ('kg','litre','piece')),product_id uuid,minimum numeric(20,4) not null check(minimum>=0),active boolean not null,version integer not null default 1,unique(company_id,id),unique(company_id,sku),unique(company_id,product_id),foreign key(company_id,product_id) references public.products(company_id,id),check((kind='finished' and product_id is not null and unit='piece') or (kind<>'finished' and product_id is null)));
create table public.operation_settings(company_id uuid primary key references public.companies(id),raw uuid not null,packaging uuid not null,finished uuid not null,payable uuid not null,cogs uuid not null,waste uuid not null,opening uuid not null,
 foreign key(company_id,raw) references public.accounts(company_id,id),foreign key(company_id,packaging) references public.accounts(company_id,id),foreign key(company_id,finished) references public.accounts(company_id,id),foreign key(company_id,payable) references public.accounts(company_id,id),foreign key(company_id,cogs) references public.accounts(company_id,id),foreign key(company_id,waste) references public.accounts(company_id,id),foreign key(company_id,opening) references public.accounts(company_id,id));
create table public.recipes(id uuid primary key,company_id uuid not null references public.companies(id),name text not null check(length(trim(name)) between 1 and 150),output_item uuid not null,inputs jsonb not null,active boolean not null,version integer not null default 1,unique(company_id,id),foreign key(company_id,output_item) references public.stock_items(company_id,id));
create index recipes_output on public.recipes(company_id,output_item);
create table public.operation_events(id uuid primary key,company_id uuid not null references public.companies(id),kind text not null check(kind in ('purchase','expense','payment','opening','waste','production','sale')),reference text not null check(length(trim(reference)) between 1 and 80),date date not null check(isfinite(date)),due_date date check(isfinite(due_date) and due_date>=date),supplier_id uuid,document_id uuid,amount numeric(20,4) not null check(amount>=0),detail jsonb not null,journal_id uuid not null,reversal_id uuid,created_at timestamptz not null default now(),unique(company_id,id),unique(company_id,reference),unique(company_id,journal_id),unique(company_id,reversal_id),foreign key(company_id,supplier_id) references public.suppliers(company_id,id),foreign key(company_id,journal_id) references public.journals(company_id,id),foreign key(company_id,reversal_id) references public.journals(company_id,id));
create index operation_supplier on public.operation_events(company_id,supplier_id);
create index operation_document on public.operation_events(company_id,document_id);
create index operation_dates on public.operation_events(company_id,date);
create table public.stock_lots(id uuid primary key default gen_random_uuid(),company_id uuid not null references public.companies(id),item_id uuid not null,event_id uuid not null,code text not null check(length(trim(code)) between 1 and 80),received_on date not null check(isfinite(received_on)),expires_on date check(isfinite(expires_on) and expires_on>=received_on),quantity numeric(20,4) not null check(quantity>0),remaining numeric(20,4) not null check(remaining>=0 and remaining<=quantity),value numeric(20,4) not null check(value>=0),remaining_value numeric(20,4) not null check(remaining_value>=0 and remaining_value<=value),unique(company_id,id),unique(company_id,code),foreign key(company_id,item_id) references public.stock_items(company_id,id),foreign key(company_id,event_id) references public.operation_events(company_id,id),check(remaining<>0 or remaining_value=0));
create index lots_item on public.stock_lots(company_id,item_id,expires_on,received_on);
create index lots_event on public.stock_lots(company_id,event_id);
create table cane_private.operation_requests(company_id uuid not null references public.companies(id),key uuid not null,request jsonb not null,result uuid not null,primary key(company_id,key));
alter table cane_private.operation_requests enable row level security;
revoke all on cane_private.operation_requests from public,anon,authenticated;
do $$ declare t text;begin
 foreach t in array array['suppliers','stock_items','operation_settings','recipes','operation_events','stock_lots'] loop
  execute format('alter table public.%I enable row level security',t);execute format('revoke all on public.%I from public,anon,authenticated',t);
 end loop;
end $$;
-- Stock reads are provided only through the checked snapshot, with costs redacted for stock roles.
create function cane_private.guard_operation_history() returns trigger language plpgsql set search_path='' as $$ begin
 if tg_op='DELETE' then raise exception 'Operation history cannot be deleted';end if;
 if (to_jsonb(new)-'reversal_id')<>(to_jsonb(old)-'reversal_id') or old.reversal_id is not null or new.reversal_id is null then raise exception 'Operation facts are immutable';end if;
 return new;end $$;
create trigger operation_history before update or delete on public.operation_events for each row execute function cane_private.guard_operation_history();
revoke all on function cane_private.guard_operation_history() from public,anon,authenticated;

-- A single journal implementation is shared by finance and tightly checked operational commands.
create function cane_private.post_internal(
 p_company uuid,p_key uuid,p_date date,p_reference text,p_description text,p_lines jsonb,p_reversal uuid default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_existing public.journals%rowtype; v_period public.fiscal_periods%rowtype;
 v_id uuid:=gen_random_uuid(); v_request jsonb; v_line jsonb; v_debit numeric; v_credit numeric;
 v_total_debit numeric:=0; v_total_credit numeric:=0; v_account uuid; v_n integer:=0;
begin
 if auth.uid() is null then raise exception 'Not authorized'; end if;
 perform 1 from public.companies where id=p_company for update;
 if not found then raise exception 'Company not found'; end if;
 p_reference:=trim(p_reference); p_description:=trim(p_description);
 if p_key is null or p_date is null or p_reference is null or p_description is null
    or length(trim(p_reference)) not between 1 and 80 or length(trim(p_description)) not between 1 and 500 then
   raise exception 'Posting key, date, reference and description are required';
 end if;
 v_request:=jsonb_build_object('date',p_date,'reference',p_reference,'description',p_description,'lines',p_lines,'reversal_of',p_reversal);
 select * into v_existing from public.journals where company_id=p_company and idempotency_key=p_key;
 if found then
   if v_existing.request<>v_request then raise exception 'Idempotency key conflicts with another request'; end if;
   return v_existing.id;
 end if;
 select * into v_period from public.fiscal_periods
   where company_id=p_company and p_date between starts_on and ends_on for update;
 if not found or v_period.locked then raise exception 'Posting requires an open fiscal period'; end if;
 if jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'Lines must be an array'; end if;
 if jsonb_array_length(p_lines) not between 2 and 100 then raise exception 'Use 2–100 lines'; end if;
 if p_reversal is not null then
   perform 1 from public.journals where company_id=p_company and id=p_reversal and state='posted' and reversal_of is null;
   if not found then raise exception 'Original journal not found or is a reversal'; end if;
 end if;
 insert into public.journals(id,company_id,period_id,idempotency_key,reference,posting_date,description,request,reversal_of,posted_by)
 values(v_id,p_company,v_period.id,p_key,p_reference,p_date,p_description,v_request,p_reversal,auth.uid());
 for v_line in select value from jsonb_array_elements(p_lines) loop
   if jsonb_typeof(v_line->'debit') is distinct from 'string' or jsonb_typeof(v_line->'credit') is distinct from 'string'
      or coalesce(v_line->>'debit','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$'
      or coalesce(v_line->>'credit','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then
     raise exception 'Amounts must be nonnegative decimal strings, maximum 16 whole and 4 fractional digits';
   end if;
   v_debit:=(v_line->>'debit')::numeric; v_credit:=(v_line->>'credit')::numeric;
   if not ((v_debit>0 and v_credit=0) or (v_credit>0 and v_debit=0)) then raise exception 'Each line needs exactly one positive side'; end if;
   v_account:=(v_line->>'account_id')::uuid;
   perform 1 from public.accounts where id=v_account and company_id=p_company and (active or p_reversal is not null);
   if not found then raise exception 'Account must be active and belong to this company'; end if;
   v_n:=v_n+1;
   insert into public.journal_lines(company_id,journal_id,account_id,line_number,debit,credit)
   values(p_company,v_id,v_account,v_n,v_debit,v_credit);
   v_total_debit:=v_total_debit+v_debit; v_total_credit:=v_total_credit+v_credit;
 end loop;
 if v_total_debit<>v_total_credit then raise exception 'Debits and credits must balance'; end if;
 update public.journals set state='posted' where id=v_id;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail)
 values(p_company,auth.uid(),case when p_reversal is null then 'journal.posted' else 'journal.reversed' end,v_id,
 jsonb_build_object('reference',p_reference,'reversal_of',p_reversal,'total',v_total_debit::text));
 return v_id;
end; $$;

revoke all on function cane_private.post_internal(uuid,uuid,date,text,text,jsonb,uuid) from public,anon,authenticated;
create or replace function cane_private.post_core(p_company uuid,p_key uuid,p_date date,p_reference text,p_description text,p_lines jsonb,p_reversal uuid default null) returns uuid language plpgsql security definer set search_path='' as $$ begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Not authorized';end if;
 return cane_private.post_internal(p_company,p_key,p_date,p_reference,p_description,p_lines,p_reversal);end $$;

create function cane_private.operation_reverse(p_company uuid,p_journal uuid,p_date date,p_reason text) returns uuid language plpgsql security definer set search_path='' as $$
declare v_lines jsonb;begin
 if auth.uid() is null or length(trim(coalesce(p_reason,''))) not between 3 and 400 then raise exception 'A correction reason is required';end if;
 select jsonb_agg(jsonb_build_object('account_id',account_id,'debit',credit::text,'credit',debit::text) order by line_number) into v_lines from public.journal_lines where company_id=p_company and journal_id=p_journal;
 return cane_private.post_internal(p_company,gen_random_uuid(),p_date,'REV-'||p_journal::text,'Reversal: '||p_reason,v_lines,p_journal);
end $$;
revoke all on function cane_private.operation_reverse(uuid,uuid,date,text) from public,anon,authenticated;

create function cane_private.stock_date(p_company uuid,p_date date) returns void language plpgsql set search_path='' as $$ begin
 if p_date is null or not isfinite(p_date) or p_date>current_date then raise exception 'Use an actual stock date, not a future date';end if;
 if exists(select 1 from public.operation_events e left join public.journals r on r.id=e.reversal_id and r.company_id=e.company_id where e.company_id=p_company and e.kind in ('purchase','opening','waste','production','sale') and (e.date>p_date or r.posting_date>p_date)) then raise exception 'Stock entries must follow the latest stock movement date';end if;
end $$;
revoke all on function cane_private.stock_date(uuid,date) from public,anon,authenticated;
create function cane_private.consume_stock(p_company uuid,p_item uuid,p_qty numeric,p_date date,p_allow_expired boolean default false) returns jsonb language plpgsql set search_path='' as $$
declare l public.stock_lots%rowtype;v_need numeric:=p_qty;v_take numeric;v_cost numeric;v_lines jsonb:='[]';begin
 if p_qty is null or p_qty<=0 or p_qty<>round(p_qty,4) then raise exception 'Use a positive quantity with up to four decimals';end if;
 for l in select * from public.stock_lots where company_id=p_company and item_id=p_item and remaining>0 and received_on<=p_date and (p_allow_expired or expires_on is null or expires_on>=p_date) order by expires_on nulls last,received_on,id for update loop
  v_take:=least(v_need,l.remaining);v_cost:=case when v_take=l.remaining then l.remaining_value else round(l.remaining_value*v_take/l.remaining,4) end;
  update public.stock_lots set remaining=remaining-v_take,remaining_value=remaining_value-v_cost where company_id=p_company and id=l.id;
  v_lines:=v_lines||jsonb_build_array(jsonb_build_object('lot_id',l.id,'item_id',p_item,'quantity',v_take::text,'cost',v_cost::text));
  v_need:=v_need-v_take;exit when v_need=0;
 end loop;
 if v_need<>0 then raise exception 'Insufficient unexpired stock for this date';end if;return v_lines;
end $$;
revoke all on function cane_private.consume_stock(uuid,uuid,numeric,date,boolean) from public,anon,authenticated;

create function cane_private.operation_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare op text:=p_command->>'action';v_id uuid:=(p_command->>'id')::uuid;v_date date:=(p_command->>'date')::date;v_version integer:=(p_command->>'version')::integer;
 v_old cane_private.operation_requests%rowtype;v_item public.stock_items%rowtype;v_recipe public.recipes%rowtype;v_event public.operation_events%rowtype;v_settings public.operation_settings%rowtype;
 v_lines jsonb:='[]';v_moves jsonb:='[]';v_data jsonb;v_input jsonb;v_detail jsonb:='{}';v_qty numeric;v_cost numeric;v_total numeric:=0;v_account uuid;v_journal uuid;v_kind text;v_field text;v_supplier uuid;v_due date;v_doc uuid;v_receipt public.stock_lots%rowtype;v_count integer;v_output uuid;v_expected numeric;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant','inventory','production']) then raise exception 'Not authorized';end if;
 if op not in ('item','recipe','production') and not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Not authorized';end if;
 if op in ('recipe','production') and not cane_private.has_role(p_company,array['administrator','accountant','production']) then raise exception 'Not authorized';end if;
 if op='settings' and not cane_private.has_role(p_company,array['administrator']) then raise exception 'Not authorized';end if;
 if p_key is null or v_id is null or op is null or octet_length(p_command::text)>200000 then raise exception 'Invalid operation command';end if;
 perform 1 from public.companies where id=p_company for update;
 select * into v_old from cane_private.operation_requests where company_id=p_company and key=p_key;
 if found then if v_old.request<>p_command then raise exception 'Idempotency key conflicts with another request';end if;return v_old.result;end if;
 if op in ('supplier','item','recipe') and (v_version is null or v_version<0) then raise exception 'Record version required';end if;
 if op='supplier' then
  if exists(select 1 from public.suppliers where company_id=p_company and id=v_id and version<>v_version) then raise exception 'Record changed; reload before saving';end if;
  if not exists(select 1 from public.suppliers where company_id=p_company and id=v_id) and v_version<>0 then raise exception 'Supplier not found';end if;
  insert into public.suppliers(id,company_id,name,phone,email,address,active) values(v_id,p_company,trim(p_command->>'name'),trim(coalesce(p_command->>'phone','')),trim(coalesce(p_command->>'email','')),trim(coalesce(p_command->>'address','')),(p_command->>'active')::boolean)
  on conflict(id) do update set name=excluded.name,phone=excluded.phone,email=excluded.email,address=excluded.address,active=excluded.active,version=suppliers.version+1 where suppliers.company_id=p_company;
  get diagnostics v_count=row_count;if v_count<>1 then raise exception 'Identifier already used';end if;
 elsif op='settings' then
  if exists(select 1 from public.operation_events where company_id=p_company) then raise exception 'Mappings freeze after the first operation';end if;
  if exists(select 1 from public.sales_invoices where company_id=p_company and journal_id is not null) then raise exception 'Configure stock control before the first sales posting; use a clean pilot company';end if;
  foreach v_field in array array['raw','packaging','finished','payable','cogs','waste','opening'] loop
   v_kind:=case when v_field='payable' then 'Liability' when v_field in ('cogs','waste') then 'Expense' when v_field='opening' then 'Equity' else 'Asset' end;
   if not exists(select 1 from public.accounts where company_id=p_company and id=(p_command->>v_field)::uuid and kind=v_kind and active) then raise exception 'Choose active company accounts of the correct type';end if;
  end loop;
  if (select count(distinct value) from jsonb_each_text(p_command) where key in ('raw','packaging','finished','payable','cogs','waste','opening'))<>7 then raise exception 'Choose distinct operational accounts';end if;
  insert into public.operation_settings values(p_company,(p_command->>'raw')::uuid,(p_command->>'packaging')::uuid,(p_command->>'finished')::uuid,(p_command->>'payable')::uuid,(p_command->>'cogs')::uuid,(p_command->>'waste')::uuid,(p_command->>'opening')::uuid)
  on conflict(company_id) do update set raw=excluded.raw,packaging=excluded.packaging,finished=excluded.finished,payable=excluded.payable,cogs=excluded.cogs,waste=excluded.waste,opening=excluded.opening;
 elsif op='item' then
  select * into v_item from public.stock_items where company_id=p_company and id=v_id;
  if found then
   if v_item.version<>v_version then raise exception 'Record changed; reload before saving';end if;
   if exists(select 1 from public.stock_lots where company_id=p_company and item_id=v_id) or exists(select 1 from public.recipes where company_id=p_company and (output_item=v_id or inputs @> jsonb_build_array(jsonb_build_object('item_id',v_id)))) then
    if v_item.kind is distinct from p_command->>'kind' or v_item.unit is distinct from p_command->>'unit' or v_item.product_id is distinct from nullif(p_command->>'product_id','')::uuid then raise exception 'Used item kind, unit and product link cannot change';end if;
   end if;
  elsif v_version<>0 then raise exception 'Item not found';end if;
  if p_command->>'kind'='finished' and not exists(select 1 from public.products where company_id=p_company and id=nullif(p_command->>'product_id','')::uuid) then raise exception 'Choose a company product';end if;
  if jsonb_typeof(p_command->'minimum') is distinct from 'string' or coalesce(p_command->>'minimum','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Minimum must be a decimal string';end if;
  insert into public.stock_items(id,company_id,sku,name,kind,unit,product_id,minimum,active) values(v_id,p_company,upper(trim(p_command->>'sku')),trim(p_command->>'name'),p_command->>'kind',p_command->>'unit',nullif(p_command->>'product_id','')::uuid,(p_command->>'minimum')::numeric,(p_command->>'active')::boolean)
  on conflict(id) do update set sku=excluded.sku,name=excluded.name,kind=excluded.kind,unit=excluded.unit,product_id=excluded.product_id,minimum=excluded.minimum,active=excluded.active,version=stock_items.version+1 where stock_items.company_id=p_company;
  get diagnostics v_count=row_count;if v_count<>1 then raise exception 'Identifier already used';end if;
 elsif op='recipe' then
  if exists(select 1 from public.recipes where company_id=p_company and id=v_id and version<>v_version) then raise exception 'Recipe changed; reload before saving';end if;
  if not exists(select 1 from public.recipes where company_id=p_company and id=v_id) and v_version<>0 then raise exception 'Recipe not found';end if;
  if not exists(select 1 from public.stock_items where company_id=p_company and id=(p_command->>'output_item')::uuid and kind='finished' and active) then raise exception 'Choose active finished goods output';end if;
  if jsonb_typeof(p_command->'inputs') is distinct from 'array' or jsonb_array_length(p_command->'inputs') not between 1 and 40 then raise exception 'Use 1–40 recipe inputs';end if;
  for v_input in select value from jsonb_array_elements(p_command->'inputs') loop
   if not exists(select 1 from public.stock_items where company_id=p_company and id=(v_input->>'item_id')::uuid and kind in ('raw','packaging') and active) then raise exception 'Use active raw or packaging items';end if;
   if jsonb_typeof(v_input->'quantity') is distinct from 'string' or coalesce(v_input->>'quantity','') !~ '^(0|[1-9][0-9]{0,9})(\.[0-9]{1,4})?$' or (v_input->>'quantity')::numeric<=0 then raise exception 'Use positive decimal input quantities';end if;
   if exists(select 1 from jsonb_array_elements(v_lines) x where x->>'item_id'=v_input->>'item_id') then raise exception 'Each ingredient must appear once';end if;
   v_lines:=v_lines||jsonb_build_array(jsonb_build_object('item_id',v_input->>'item_id','quantity',v_input->>'quantity'));
  end loop;
  insert into public.recipes(id,company_id,name,output_item,inputs,active) values(v_id,p_company,trim(p_command->>'name'),(p_command->>'output_item')::uuid,v_lines,(p_command->>'active')::boolean)
  on conflict(id) do update set name=excluded.name,output_item=excluded.output_item,inputs=excluded.inputs,active=excluded.active,version=recipes.version+1 where recipes.company_id=p_company;
  get diagnostics v_count=row_count;if v_count<>1 then raise exception 'Identifier already used';end if;
 else
  if not exists(select 1 from public.companies where id=p_company and environment='development') then raise exception 'Operational posting is pilot-only until production approval';end if;
  if v_date is null or not isfinite(v_date) or v_date>current_date then raise exception 'Use an actual posting date';end if;
  if length(trim(coalesce(p_command->>'reference',''))) not between 1 and 80 or length(coalesce(p_command->>'notes',''))>500 then raise exception 'Reference required; notes maximum 500 characters';end if;
  select * into v_settings from public.operation_settings where company_id=p_company;if not found then raise exception 'Administrator must configure operational accounts';end if;
  if op in ('purchase','opening','production','waste') then perform cane_private.stock_date(p_company,v_date);end if;
  if op in ('purchase','expense') then
   v_supplier:=(p_command->>'supplier_id')::uuid;v_due:=(p_command->>'due_date')::date;
   if not exists(select 1 from public.suppliers where company_id=p_company and id=v_supplier and active) then raise exception 'Choose an active supplier';end if;
   if v_due is null or not isfinite(v_due) or v_due<v_date then raise exception 'Due date must follow the bill date';end if;
  end if;
  if op in ('purchase','opening') then
   if jsonb_typeof(p_command->'lines') is distinct from 'array' or jsonb_array_length(p_command->'lines') not between 1 and 40 then raise exception 'Use 1–40 received stock lines';end if;
   for v_input in select value from jsonb_array_elements(p_command->'lines') loop
    select * into v_item from public.stock_items where company_id=p_company and id=(v_input->>'item_id')::uuid and active;if not found then raise exception 'Choose an active company stock item';end if;
    if jsonb_typeof(v_input->'quantity') is distinct from 'string' or coalesce(v_input->>'quantity','') !~ '^(0|[1-9][0-9]{0,9})(\.[0-9]{1,4})?$' or jsonb_typeof(v_input->'unit_cost') is distinct from 'string' or coalesce(v_input->>'unit_cost','') !~ '^(0|[1-9][0-9]{0,9})(\.[0-9]{1,4})?$' then raise exception 'Quantities and costs must be decimal strings';end if;
    v_qty:=(v_input->>'quantity')::numeric;v_cost:=round(v_qty*(v_input->>'unit_cost')::numeric,4);
    if v_qty<=0 or v_cost<=0 or (v_item.unit='piece' and v_qty<>trunc(v_qty)) then raise exception 'Positive cost/quantity required; pieces must be whole';end if;
    if length(trim(coalesce(v_input->>'lot',''))) not between 1 and 80 then raise exception 'Batch code required';end if;
    v_account:=case v_item.kind when 'raw' then v_settings.raw when 'packaging' then v_settings.packaging else v_settings.finished end;
    v_lines:=v_lines||jsonb_build_array(jsonb_build_object('account_id',v_account,'debit',v_cost::text,'credit','0'));
    v_moves:=v_moves||jsonb_build_array(jsonb_build_object('item_id',v_item.id,'quantity',v_qty::text,'cost',v_cost::text,'lot',trim(v_input->>'lot'),'expiry',nullif(v_input->>'expiry','')));v_total:=v_total+v_cost;
   end loop;
   v_lines:=v_lines||jsonb_build_array(jsonb_build_object('account_id',case when op='opening' then v_settings.opening else v_settings.payable end,'debit','0','credit',v_total::text));
   v_detail:=jsonb_build_object('inbound',v_moves,'notes',coalesce(p_command->>'notes',''));
  elsif op='expense' then
   if jsonb_typeof(p_command->'amount') is distinct from 'string' or coalesce(p_command->>'amount','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Amount must be a decimal string';end if;
   v_total:=(p_command->>'amount')::numeric;v_account:=(p_command->>'expense_account')::uuid;
   if v_total<=0 or not exists(select 1 from public.accounts where company_id=p_company and id=v_account and kind='Expense' and active and id not in (v_settings.cogs,v_settings.waste)) then raise exception 'Choose an active operating expense account and positive amount';end if;
   v_lines:=jsonb_build_array(jsonb_build_object('account_id',v_account,'debit',v_total::text,'credit','0'),jsonb_build_object('account_id',v_settings.payable,'debit','0','credit',v_total::text));v_detail:=jsonb_build_object('notes',coalesce(p_command->>'notes',''),'expense_account',v_account);
  elsif op='payment' then
   v_doc:=(p_command->>'document_id')::uuid;select * into v_event from public.operation_events where company_id=p_company and id=v_doc and kind in ('purchase','expense') and reversal_id is null;
   if not found then raise exception 'Choose an unreversed supplier bill';end if;v_supplier:=v_event.supplier_id;
   if v_date<v_event.date then raise exception 'Payment cannot predate the bill';end if;
   if jsonb_typeof(p_command->'amount') is distinct from 'string' or coalesce(p_command->>'amount','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Amount must be a decimal string';end if;
   v_total:=(p_command->>'amount')::numeric;
   if v_total<=0 or v_total>v_event.amount-coalesce((select sum(amount) from public.operation_events where company_id=p_company and kind='payment' and document_id=v_doc and reversal_id is null),0) then raise exception 'Payment exceeds the outstanding bill balance';end if;
   select case p_command->>'method' when 'cash' then cash when 'bank' then bank when 'mobile_money' then mobile_money end into v_account from public.sales_settings where company_id=p_company;
   if v_account is null then raise exception 'Configure sales payment accounts and choose a payment method';end if;
   v_lines:=jsonb_build_array(jsonb_build_object('account_id',v_settings.payable,'debit',v_total::text,'credit','0'),jsonb_build_object('account_id',v_account,'debit','0','credit',v_total::text));v_detail:=jsonb_build_object('method',p_command->>'method','notes',coalesce(p_command->>'notes',''));
  elsif op in ('production','waste') then
   if op='production' then
    select * into v_recipe from public.recipes where company_id=p_company and id=(p_command->>'recipe_id')::uuid and active;
    if not found or v_recipe.version is distinct from (p_command->>'recipe_version')::integer then raise exception 'Recipe changed or inactive; reload';end if;
    if coalesce(p_command->>'output_quantity','') !~ '^[1-9][0-9]{0,5}$' then raise exception 'Output must be whole bottles';end if;
    v_output:=v_recipe.output_item;
    if not exists(select 1 from public.stock_items where company_id=p_company and id=v_output and active) then raise exception 'Output item inactive';end if;
    if length(trim(coalesce(p_command->>'lot',''))) not between 1 and 80 or nullif(p_command->>'expiry','') is null then raise exception 'Production batch code and expiry required';end if;
    if jsonb_typeof(p_command->'inputs') is distinct from 'array' or jsonb_array_length(p_command->'inputs')<>jsonb_array_length(v_recipe.inputs) then raise exception 'Supply actual quantities for every recipe input';end if;
    v_data:=p_command->'inputs';
   else v_data:=jsonb_build_array(jsonb_build_object('item_id',p_command->>'item_id','quantity',p_command->>'quantity'));end if;
   for v_input in select value from jsonb_array_elements(v_data) loop
    select * into v_item from public.stock_items where company_id=p_company and id=(v_input->>'item_id')::uuid and active;if not found then raise exception 'Active stock item required';end if;
    if jsonb_typeof(v_input->'quantity') is distinct from 'string' or coalesce(v_input->>'quantity','') !~ '^(0|[1-9][0-9]{0,9})(\.[0-9]{1,4})?$' then raise exception 'Actual quantities must be decimal strings';end if;
    v_qty:=(v_input->>'quantity')::numeric;if v_item.unit='piece' and v_qty<>trunc(v_qty) then raise exception 'Pieces must be whole';end if;
    if op='production' then
     select (x->>'quantity')::numeric*(p_command->>'output_quantity')::numeric into v_expected from jsonb_array_elements(v_recipe.inputs) x where x->>'item_id'=v_item.id::text;
     if not found or (select count(*) from jsonb_array_elements(v_data) x where x->>'item_id'=v_item.id::text)<>1 then raise exception 'Each recipe input must appear exactly once';end if;
     if v_qty<>v_expected and length(trim(coalesce(p_command->>'notes','')))<3 then raise exception 'Explain actual consumption that differs from recipe';end if;
    end if;
    v_detail:=cane_private.consume_stock(p_company,v_item.id,v_qty,v_date,op='waste');v_moves:=v_moves||v_detail;
    select coalesce(sum((x->>'cost')::numeric),0) into v_cost from jsonb_array_elements(v_detail) x;v_total:=v_total+v_cost;
    v_account:=case v_item.kind when 'raw' then v_settings.raw when 'packaging' then v_settings.packaging else v_settings.finished end;
    if v_cost>0 then v_lines:=v_lines||jsonb_build_array(jsonb_build_object('account_id',v_account,'debit','0','credit',v_cost::text));end if;
   end loop;
   if v_total<=0 then raise exception 'Consumed stock must have positive cost';end if;
   v_lines:=v_lines||jsonb_build_array(jsonb_build_object('account_id',case when op='production' then v_settings.finished else v_settings.waste end,'debit',v_total::text,'credit','0'));
   v_detail:=jsonb_build_object('consumed',v_moves,'notes',coalesce(p_command->>'notes',''),'recipe',case when op='production' then to_jsonb(v_recipe)-'company_id' else null end,'actual_inputs',v_data);
   if op='production' then v_detail:=v_detail||jsonb_build_object('inbound',jsonb_build_array(jsonb_build_object('item_id',v_output,'quantity',p_command->>'output_quantity','cost',v_total::text,'lot',trim(p_command->>'lot'),'expiry',p_command->>'expiry')));end if;
  elsif op='reverse' then
   select * into v_event from public.operation_events where company_id=p_company and id=(p_command->>'event_id')::uuid and reversal_id is null and kind<>'sale';
   if not found then raise exception 'Unreversed operation not found';end if;
   if v_date<v_event.date then raise exception 'Reversal cannot predate the original';end if;
   if v_event.kind in ('purchase','expense') and exists(select 1 from public.operation_events where company_id=p_company and document_id=v_event.id and kind='payment' and reversal_id is null) then raise exception 'Reverse payments before reversing the bill';end if;
   if v_event.kind in ('purchase','opening','production','waste') then perform cane_private.stock_date(p_company,v_date);end if;
   if exists(select 1 from public.stock_lots where company_id=p_company and event_id=v_event.id and (remaining<>quantity or remaining_value<>value)) then raise exception 'Output stock has been used; reverse downstream movements first';end if;
   update public.stock_lots set remaining=0,remaining_value=0 where company_id=p_company and event_id=v_event.id;
   for v_input in select value from jsonb_array_elements(coalesce(v_event.detail->'consumed','[]')) loop
    update public.stock_lots set remaining=remaining+(v_input->>'quantity')::numeric,remaining_value=remaining_value+(v_input->>'cost')::numeric where company_id=p_company and id=(v_input->>'lot_id')::uuid;
   end loop;
   v_journal:=cane_private.operation_reverse(p_company,v_event.journal_id,v_date,p_command->>'reason');
   update public.operation_events set reversal_id=v_journal where company_id=p_company and id=v_event.id;
   v_id:=v_event.id;
  else raise exception 'Unknown operational action';end if;
  if op<>'reverse' then
   v_journal:=cane_private.post_internal(p_company,p_key,v_date,'DEV-OPS-'||v_id::text,'Pilot '||op,v_lines,null);
   insert into public.operation_events(id,company_id,kind,reference,date,due_date,supplier_id,document_id,amount,detail,journal_id) values(v_id,p_company,op,trim(p_command->>'reference'),v_date,v_due,v_supplier,v_doc,v_total,v_detail,v_journal);
   for v_input in select value from jsonb_array_elements(coalesce(v_detail->'inbound','[]')) loop
    insert into public.stock_lots(company_id,item_id,event_id,code,received_on,expires_on,quantity,remaining,value,remaining_value) values(p_company,(v_input->>'item_id')::uuid,v_id,v_input->>'lot',v_date,nullif(v_input->>'expiry','')::date,(v_input->>'quantity')::numeric,(v_input->>'quantity')::numeric,(v_input->>'cost')::numeric,(v_input->>'cost')::numeric);
   end loop;
  end if;
 end if;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'operations.'||op,v_id,jsonb_build_object('request_key',p_key));
 insert into cane_private.operation_requests values(p_company,p_key,p_command,v_id);return v_id;
end $$;
create function public.operation_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language sql security invoker set search_path='' as $$ select cane_private.operation_command(p_company,p_key,p_command); $$;
revoke all on function cane_private.operation_command(uuid,uuid,jsonb),public.operation_command(uuid,uuid,jsonb) from public,anon;
grant execute on function cane_private.operation_command(uuid,uuid,jsonb),public.operation_command(uuid,uuid,jsonb) to authenticated;

-- Stock-linked sales must succeed or roll back together with their receivable/revenue posting.
alter function cane_private.sales_command(uuid,uuid,jsonb) rename to sales_command_base;
revoke all on function cane_private.sales_command_base(uuid,uuid,jsonb) from public,anon,authenticated;
create function cane_private.sales_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare v_id uuid;v_invoice public.sales_invoices%rowtype;s public.operation_settings%rowtype;e public.operation_events%rowtype;v_input jsonb;v_stock jsonb;v_moves jsonb:='[]';v_total numeric:=0;v_cost numeric;v_item uuid;v_journal uuid;v_date date;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant','sales']) then raise exception 'Not authorized';end if;
 perform 1 from public.companies where id=p_company for update;
 v_id:=cane_private.sales_command_base(p_company,p_key,p_command);
 if p_command->>'action'='post' and not exists(select 1 from public.operation_events where company_id=p_company and kind='sale' and document_id=v_id) then
  select * into s from public.operation_settings where company_id=p_company;if not found then return v_id;end if;
  select * into v_invoice from public.sales_invoices where company_id=p_company and id=v_id;v_date:=v_invoice.invoice_date;perform cane_private.stock_date(p_company,v_date);
  for v_input in select value from jsonb_array_elements(v_invoice.lines) loop
   select id into v_item from public.stock_items where company_id=p_company and product_id=(v_input->>'product_id')::uuid and active;
   if not found then raise exception 'Link every invoiced product to an active finished stock item';end if;
   v_stock:=cane_private.consume_stock(p_company,v_item,(v_input->>'quantity')::numeric,v_date,false);v_moves:=v_moves||v_stock;
  end loop;
  select sum((x->>'cost')::numeric) into v_total from jsonb_array_elements(v_moves) x;
  if v_total<=0 then raise exception 'Finished stock must have positive cost';end if;
  v_journal:=cane_private.post_internal(p_company,gen_random_uuid(),v_date,'DEV-COGS-'||v_id::text,'Pilot sales cost of goods',jsonb_build_array(jsonb_build_object('account_id',s.cogs,'debit',v_total::text,'credit','0'),jsonb_build_object('account_id',s.finished,'debit','0','credit',v_total::text)),null);
  insert into public.operation_events(id,company_id,kind,reference,date,document_id,amount,detail,journal_id) values(gen_random_uuid(),p_company,'sale','SALE-'||v_id::text,v_date,v_id,v_total,jsonb_build_object('consumed',v_moves),v_journal);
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
create or replace function public.sales_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language sql security invoker set search_path='' as $$ select cane_private.sales_command(p_company,p_key,p_command); $$;
revoke all on function cane_private.sales_command(uuid,uuid,jsonb) from public,anon;
grant execute on function cane_private.sales_command(uuid,uuid,jsonb) to authenticated;
create or replace function cane_private.reverse_journal(p_company uuid,p_journal uuid,p_key uuid,p_date date,p_reason text) returns uuid language plpgsql security definer set search_path='' as $$ begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Not authorized';end if;
 perform 1 from public.companies where id=p_company for update;
 if exists(select 1 from public.sales_invoices where company_id=p_company and journal_id=p_journal) or exists(select 1 from public.sales_receipts where company_id=p_company and journal_id=p_journal) or exists(select 1 from public.operation_events where company_id=p_company and journal_id=p_journal) then raise exception 'Use the sales workspace or operations workspace for linked reversals';end if;
 return cane_private.reverse_journal_core(p_company,p_journal,p_key,p_date,p_reason);end $$;

create function cane_private.operation_snapshot(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$ declare f boolean:=cane_private.has_role(p_company,array['administrator','accountant']);begin
 if not cane_private.has_role(p_company,array['administrator','accountant','inventory','production']) then raise exception 'Not authorized';end if;
 if (select count(*) from public.operation_events where company_id=p_company)>2000 or (select count(*) from public.stock_lots where company_id=p_company)>3000 or (select count(*) from public.stock_items where company_id=p_company)>1000 or (select count(*) from public.suppliers where company_id=p_company)>1000 or (select count(*) from public.recipes where company_id=p_company)>500 then raise exception 'Operational snapshot limit reached; pagination required';end if;
 return jsonb_build_object(
 'suppliers',case when f then coalesce((select jsonb_agg(to_jsonb(x)-'company_id' order by x.name) from public.suppliers x where company_id=p_company),'[]') else '[]'::jsonb end,
 'items',coalesce((select jsonb_agg((to_jsonb(x)-array['company_id','minimum'])||jsonb_build_object('minimum',x.minimum::text,'on_hand',coalesce((select sum(remaining) from public.stock_lots where company_id=p_company and item_id=x.id),0)::text) order by x.name) from public.stock_items x where x.company_id=p_company),'[]'),
 'lots',coalesce((select jsonb_agg((to_jsonb(x)-array['company_id','quantity','remaining','value','remaining_value'])||jsonb_build_object('quantity',x.quantity::text,'remaining',x.remaining::text,'value',case when f then x.value::text else null end,'remaining_value',case when f then x.remaining_value::text else null end) order by x.expires_on nulls last,x.received_on,x.id) from public.stock_lots x where company_id=p_company),'[]'),
 'recipes',coalesce((select jsonb_agg(to_jsonb(x)-'company_id' order by x.name) from public.recipes x where company_id=p_company),'[]'),
 'events',coalesce((select jsonb_agg((to_jsonb(x)-array['company_id','amount','detail'])||jsonb_build_object('amount',case when f then x.amount::text else null end,'detail',case when f then x.detail else jsonb_build_object('notes',x.detail->>'notes','actual_inputs',x.detail->'actual_inputs','inbound',(select jsonb_agg(i-'cost') from jsonb_array_elements(coalesce(x.detail->'inbound','[]')) i)) end,'paid',case when f then coalesce((select sum(amount) from public.operation_events where company_id=p_company and kind='payment' and document_id=x.id and reversal_id is null),0)::text else null end) order by x.date desc,x.created_at desc) from public.operation_events x where x.company_id=p_company and (f or x.kind='production')),'[]'),
 'settings',case when f then (select to_jsonb(x)-'company_id' from public.operation_settings x where company_id=p_company) else null end,
 'accounts',case when f then coalesce((select jsonb_agg(jsonb_build_object('id',id,'code',code,'name',name,'kind',kind) order by code) from public.accounts where company_id=p_company and active),'[]') else '[]'::jsonb end,
 'products',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'sku',sku,'size_ml',size_ml) order by name,size_ml) from public.products where company_id=p_company),'[]'));
end $$;
create function public.operation_snapshot(p_company uuid) returns jsonb language sql stable security invoker set search_path='' as $$ select cane_private.operation_snapshot(p_company); $$;
revoke all on function cane_private.operation_snapshot(uuid),public.operation_snapshot(uuid) from public,anon;
grant execute on function cane_private.operation_snapshot(uuid),public.operation_snapshot(uuid) to authenticated;

-- Narrow indexes for the seven account mapping foreign keys.
do $$ declare x text;begin foreach x in array array['raw','packaging','finished','payable','cogs','waste','opening'] loop execute format('create index %I on public.operation_settings(company_id,%I)','operation_settings_'||x,x);end loop;end $$;
alter function cane_private.sales_snapshot(uuid) rename to sales_snapshot_base;
revoke all on function cane_private.sales_snapshot_base(uuid) from public,anon,authenticated;
create function cane_private.sales_snapshot(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$ begin
 if not cane_private.has_role(p_company,array['administrator','accountant','sales']) then raise exception 'Not authorized';end if;
 return cane_private.sales_snapshot_base(p_company)||jsonb_build_object('inventory_enabled',exists(select 1 from public.operation_settings where company_id=p_company));end $$;
create or replace function public.sales_snapshot(p_company uuid) returns jsonb language sql stable security invoker set search_path='' as $$ select cane_private.sales_snapshot(p_company); $$;
revoke all on function cane_private.sales_snapshot(uuid) from public,anon;
grant execute on function cane_private.sales_snapshot(uuid) to authenticated;
create function cane_private.business_snapshot(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$ begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Not authorized';end if;
 return jsonb_build_object('ledger',cane_private.accounting_snapshot(p_company),'sales',cane_private.sales_snapshot(p_company),'operations',cane_private.operation_snapshot(p_company));end $$;
create function public.business_snapshot(p_company uuid) returns jsonb language sql stable security invoker set search_path='' as $$ select cane_private.business_snapshot(p_company); $$;
revoke all on function cane_private.business_snapshot(uuid),public.business_snapshot(uuid) from public,anon;
grant execute on function cane_private.business_snapshot(uuid),public.business_snapshot(uuid) to authenticated;
commit;
