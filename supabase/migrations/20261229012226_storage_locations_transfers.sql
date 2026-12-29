begin;
create table public.stock_locations(id uuid primary key,company_id uuid not null references public.companies(id),code text not null check(code~'^[A-Z0-9-]{1,30}$'),name text not null check(length(trim(name)) between 1 and 100),active boolean not null,version integer not null default 1,unique(company_id,id),unique(company_id,code));
alter table public.stock_locations enable row level security;
revoke all on public.stock_locations from public,anon,authenticated;
alter table public.stock_lots add column location_id uuid,add column source_lot_id uuid,add foreign key(company_id,location_id) references public.stock_locations(company_id,id),add foreign key(company_id,source_lot_id) references public.stock_lots(company_id,id) deferrable initially deferred;
create index lots_location on public.stock_lots(company_id,location_id,item_id);
create index lots_source on public.stock_lots(company_id,source_lot_id);
alter table public.operation_events alter column journal_id drop not null;
alter table public.operation_events drop constraint operation_events_kind_check;
alter table public.operation_events add constraint operation_events_kind_check check(kind in ('purchase','expense','payment','opening','waste','production','sale','cost_allocation','sales_return','stock_count','transfer'));
alter table public.operation_events add column transfer_reversed_on date check(isfinite(transfer_reversed_on)),add column transfer_reversed_by uuid references auth.users(id),add column transfer_correction_reason text;
create index operation_transfer_reviewer on public.operation_events(transfer_reversed_by);
alter table public.operation_events add constraint operation_financial_kind check((kind='transfer' and journal_id is null and reversal_id is null and amount=0 and supplier_id is null and document_id is null) or (kind<>'transfer' and journal_id is not null and transfer_reversed_on is null and transfer_reversed_by is null and transfer_correction_reason is null));
alter table public.operation_events add constraint transfer_correction_complete check((transfer_reversed_on is null and transfer_reversed_by is null and transfer_correction_reason is null) or (kind='transfer' and transfer_reversed_on>=date and transfer_reversed_by is not null and length(trim(transfer_correction_reason)) between 3 and 400));
create table cane_private.location_requests(company_id uuid not null references public.companies(id),key uuid not null,request jsonb not null,result uuid not null,primary key(company_id,key));
alter table cane_private.location_requests enable row level security;
revoke all on cane_private.location_requests from public,anon,authenticated;
create or replace function cane_private.guard_operation_history() returns trigger language plpgsql set search_path='' as $$begin
 if tg_op='DELETE' then raise exception 'Operation history cannot be deleted';end if;
 if old.kind='transfer' then
  if (to_jsonb(new)-array['transfer_reversed_on','transfer_reversed_by','transfer_correction_reason'])<>(to_jsonb(old)-array['transfer_reversed_on','transfer_reversed_by','transfer_correction_reason']) or old.transfer_reversed_on is not null or new.transfer_reversed_on is null then raise exception 'Transfer facts are immutable';end if;
 elsif (to_jsonb(new)-'reversal_id')<>(to_jsonb(old)-'reversal_id') or old.reversal_id is not null or new.reversal_id is null then raise exception 'Operation facts are immutable';end if;
 return new;end$$;
create or replace function cane_private.stock_date(p_company uuid,p_date date) returns void language plpgsql set search_path='' as $$begin
 if p_date is null or not isfinite(p_date) or p_date>current_date then raise exception 'Use an actual stock date, not a future date';end if;
 if exists(select 1 from public.operation_events e left join public.journals r on r.id=e.reversal_id and r.company_id=e.company_id where e.company_id=p_company and e.kind in ('purchase','opening','waste','production','sale','cost_allocation','sales_return','stock_count','transfer') and (e.date>p_date or r.posting_date>p_date or e.transfer_reversed_on>p_date)) then raise exception 'Stock entries must follow the latest stock movement date';end if;
end$$;
create function cane_private.checked_location(p_company uuid,p_location uuid) returns uuid language plpgsql stable set search_path='' as $$begin
 if p_location is not null and not exists(select 1 from public.stock_locations where company_id=p_company and id=p_location and active) then raise exception 'Choose an active company storage location';end if;return p_location;
end$$;
revoke all on function cane_private.checked_location(uuid,uuid) from public,anon,authenticated;
create function cane_private.location_choices(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$begin
 if not cane_private.has_role(p_company,array['administrator','accountant','inventory','production','sales']) then raise exception 'Not authorized';end if;
 return coalesce((select jsonb_agg(to_jsonb(l)-'company_id' order by l.name,l.id) from public.stock_locations l where company_id=p_company),'[]');
end$$;
create function public.location_choices(p_company uuid) returns jsonb language sql stable security invoker set search_path='' as $$select cane_private.location_choices(p_company)$$;
revoke all on function cane_private.location_choices(uuid),public.location_choices(uuid) from public,anon,authenticated;
grant execute on function cane_private.location_choices(uuid),public.location_choices(uuid) to authenticated;
create function cane_private.location_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare op text:=p_command->>'action';rid uuid:=(p_command->>'id')::uuid;req cane_private.location_requests;loc public.stock_locations;lot public.stock_lots;dst public.stock_lots;ev public.operation_events;d date;target uuid;q numeric;cost numeric;detail jsonb;n integer;new_lot uuid;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant','inventory']) then raise exception 'Inventory or finance access required';end if;
 if op='location' and not cane_private.has_role(p_company,array['administrator']) then raise exception 'Administrator required to manage locations';end if;
 if p_key is null or rid is null or op is null or octet_length(p_command::text)>6000 then raise exception 'Invalid storage command';end if;
 if exists(select 1 from jsonb_object_keys(p_command) k where k not in ('action','id','version','code','name','active','date','reference','lot_id','expected_remaining','source_location_id','location_id','quantity','destination_code','reason','confirmed','event_id')) then raise exception 'Unexpected storage command field';end if;
 perform 1 from public.companies where id=p_company and environment='development' for update;if not found then raise exception 'Storage changes are development-only until production approval';end if;
 select * into req from cane_private.location_requests where company_id=p_company and key=p_key;if found then if req.request<>p_command then raise exception 'Storage retry key conflicts';end if;return req.result;end if;
 if op<>'reverse_transfer' and (select count(*) from cane_private.location_requests where company_id=p_company)>=8000 then raise exception 'Storage request capacity reached';end if;
 if op='location' then
  select * into loc from public.stock_locations where company_id=p_company and id=rid;
  if coalesce(loc.version,0) is distinct from (p_command->>'version')::integer then raise exception 'Location changed; reload';end if;
  if jsonb_typeof(p_command->'active') is distinct from 'boolean' then raise exception 'Review active location status';end if;
  if p_command->>'active'='false' and exists(select 1 from public.stock_lots where company_id=p_company and location_id=rid and remaining>0) then raise exception 'Move remaining stock before deactivating its location';end if;
  if loc.id is null and (select count(*) from public.stock_locations where company_id=p_company)>=50 then raise exception 'Storage location capacity reached';end if;
  insert into public.stock_locations values(rid,p_company,trim(p_command->>'code'),trim(p_command->>'name'),(p_command->>'active')::boolean,1) on conflict(id) do update set code=excluded.code,name=excluded.name,active=excluded.active,version=stock_locations.version+1 where stock_locations.company_id=p_company;
  get diagnostics n=row_count;if n<>1 then raise exception 'Location identifier unavailable';end if;
 elsif op in ('transfer','reverse_transfer') then
  d:=(p_command->>'date')::date;perform cane_private.stock_date(p_company,d);
  if p_command->>'confirmed' is distinct from 'true' or length(trim(coalesce(p_command->>'reason',''))) not between 3 and 400 then raise exception 'Confirm the physical transfer/correction and its reason';end if;
  if not exists(select 1 from public.fiscal_periods where company_id=p_company and d between starts_on and ends_on and not locked) then raise exception 'Use an open fiscal period for the stock movement';end if;
  if op='transfer' then
   if (select count(*) from public.operation_events where company_id=p_company)>=2000 or (select count(*) from public.stock_lots where company_id=p_company)>=3000 then raise exception 'Stock movement capacity reached';end if;
   select * into lot from public.stock_lots where company_id=p_company and id=(p_command->>'lot_id')::uuid for update;
   if not found or lot.remaining<=0 then raise exception 'Select an available company lot';end if;
   if not(p_command?'source_location_id') or lot.location_id is distinct from nullif(p_command->>'source_location_id','')::uuid then raise exception 'Source location changed; reload';end if;
   if jsonb_typeof(p_command->'expected_remaining') is distinct from 'string' or coalesce(p_command->>'expected_remaining','') !~ '^(0|[1-9][0-9]{0,9})(\.[0-9]{1,4})?$' or lot.remaining<>(p_command->>'expected_remaining')::numeric then raise exception 'Source quantity changed; reload';end if;
   if not(p_command?'location_id') then raise exception 'Select the destination location';end if;
   target:=cane_private.checked_location(p_company,nullif(p_command->>'location_id','')::uuid);
   if target is not distinct from lot.location_id then raise exception 'Choose a different destination location';end if;
   if jsonb_typeof(p_command->'quantity') is distinct from 'string' or coalesce(p_command->>'quantity','') !~ '^(0|[1-9][0-9]{0,9})(\.[0-9]{1,4})?$' then raise exception 'Transfer quantity must be an exact decimal string';end if;
   q:=(p_command->>'quantity')::numeric;if q<=0 or q>lot.remaining then raise exception 'Transfer exceeds available quantity';end if;
   if exists(select 1 from public.stock_items where company_id=p_company and id=lot.item_id and unit='piece') and q<>trunc(q) then raise exception 'Pieces must be whole';end if;
   cost:=case when q=lot.remaining then lot.remaining_value else round(lot.remaining_value*q/lot.remaining,4) end;new_lot:=gen_random_uuid();
   detail:=jsonb_build_object('source_location_id',lot.location_id,'location_id',target,'reason',trim(p_command->>'reason'),'destination_lot_id',new_lot,'consumed',jsonb_build_array(jsonb_build_object('lot_id',lot.id,'item_id',lot.item_id,'quantity',q::text,'cost',cost::text)),'inbound',jsonb_build_array(jsonb_build_object('item_id',lot.item_id,'quantity',q::text,'cost',cost::text,'lot',trim(p_command->>'destination_code'),'expiry',lot.expires_on,'source_lot',lot.id,'location_id',target)));
   insert into public.operation_events(id,company_id,kind,reference,date,amount,detail,journal_id) values(rid,p_company,'transfer',trim(p_command->>'reference'),d,0,detail,null);
   update public.stock_lots set remaining=remaining-q,remaining_value=remaining_value-cost where company_id=p_company and id=lot.id;
   insert into public.stock_lots(id,company_id,item_id,event_id,code,received_on,expires_on,quantity,remaining,value,remaining_value,location_id,source_lot_id) values(new_lot,p_company,lot.item_id,rid,trim(p_command->>'destination_code'),lot.received_on,lot.expires_on,q,q,cost,cost,target,lot.id);
  else
   select * into ev from public.operation_events where company_id=p_company and id=(p_command->>'event_id')::uuid and kind='transfer';
   if not found or ev.transfer_reversed_on is not null then raise exception 'Uncorrected company transfer required';end if;
   if d<ev.date then raise exception 'Correction cannot predate the transfer';end if;
   select * into dst from public.stock_lots where company_id=p_company and event_id=ev.id for update;
   if dst.id is null or dst.remaining<>dst.quantity or dst.remaining_value<>dst.value then raise exception 'Destination stock has been used or cost-adjusted; reverse downstream movements first';end if;
   select * into lot from public.stock_lots where company_id=p_company and id=dst.source_lot_id for update;
   update public.stock_lots set remaining=0,remaining_value=0 where company_id=p_company and id=dst.id;
   update public.stock_lots set remaining=remaining+dst.quantity,remaining_value=remaining_value+dst.value where company_id=p_company and id=lot.id;
   update public.operation_events set transfer_reversed_on=d,transfer_reversed_by=auth.uid(),transfer_correction_reason=trim(p_command->>'reason') where company_id=p_company and id=ev.id;rid:=ev.id;
  end if;
 else raise exception 'Unknown storage action';end if;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'storage.'||op,rid,jsonb_build_object('request_key',p_key,'reason',p_command->>'reason'));
 insert into cane_private.location_requests values(p_company,p_key,p_command,rid);return rid;
end$$;
create function public.location_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language sql security invoker set search_path='' as $$select cane_private.location_command(p_company,p_key,p_command)$$;
revoke all on function cane_private.location_command(uuid,uuid,jsonb),public.location_command(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function cane_private.location_command(uuid,uuid,jsonb),public.location_command(uuid,uuid,jsonb) to authenticated;

create or replace function cane_private.consume_stock(p_company uuid,p_item uuid,p_qty numeric,p_date date,p_allow_expired boolean,p_location uuid) returns jsonb language plpgsql set search_path='' as $$
declare l public.stock_lots%rowtype;v_need numeric:=p_qty;v_take numeric;v_cost numeric;v_lines jsonb:='[]';begin
 perform cane_private.checked_location(p_company,p_location);
 if p_qty is null or p_qty<=0 or p_qty<>round(p_qty,4) then raise exception 'Use a positive quantity with up to four decimals';end if;
 for l in select * from public.stock_lots where company_id=p_company and item_id=p_item and location_id is not distinct from p_location and remaining>0 and received_on<=p_date and (p_allow_expired or expires_on is null or expires_on>=p_date) order by expires_on nulls last,received_on,id for update loop
  v_take:=least(v_need,l.remaining);v_cost:=case when v_take=l.remaining then l.remaining_value else round(l.remaining_value*v_take/l.remaining,4) end;
  update public.stock_lots set remaining=remaining-v_take,remaining_value=remaining_value-v_cost where company_id=p_company and id=l.id;
  v_lines:=v_lines||jsonb_build_array(jsonb_build_object('lot_id',l.id,'item_id',p_item,'quantity',v_take::text,'cost',v_cost::text,'location_id',l.location_id));
  v_need:=v_need-v_take;exit when v_need=0;
 end loop;
 if v_need<>0 then raise exception 'Insufficient unexpired stock for this date';end if;return v_lines;
end $$;

revoke all on function cane_private.consume_stock(uuid,uuid,numeric,date,boolean,uuid) from public,anon,authenticated;

create or replace function cane_private.consume_stock(p_company uuid,p_item uuid,p_qty numeric,p_date date,p_allow_expired boolean default false) returns jsonb language sql set search_path='' as $$select cane_private.consume_stock(p_company,p_item,p_qty,p_date,p_allow_expired,null::uuid)$$;

create or replace function cane_private.invoice_stock_internal(p_company uuid,p_invoice uuid,p_location uuid) returns void language plpgsql security definer set search_path='' as $$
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
  v_moves:=v_moves||cane_private.consume_stock(p_company,v_item,(l->>'quantity')::numeric,i.invoice_date,false,cane_private.checked_location(p_company,p_location));
 end loop;
 select sum((x->>'cost')::numeric) into v_total from jsonb_array_elements(v_moves) x;if v_total<=0 then raise exception 'Finished stock must have positive cost';end if;
 j:=cane_private.post_internal(p_company,gen_random_uuid(),i.invoice_date,'DEV-COGS-'||p_invoice::text,'Pilot sales cost of goods',jsonb_build_array(jsonb_build_object('account_id',s.cogs,'debit',v_total::text,'credit','0'),jsonb_build_object('account_id',s.finished,'debit','0','credit',v_total::text)),null);
 insert into public.operation_events(id,company_id,kind,reference,date,document_id,amount,detail,journal_id) values(gen_random_uuid(),p_company,'sale','SALE-'||p_invoice::text,i.invoice_date,p_invoice,v_total,jsonb_build_object('consumed',v_moves,'location_id',p_location),j);
end;$$;

revoke all on function cane_private.invoice_stock_internal(uuid,uuid,uuid) from public,anon,authenticated;

create or replace function cane_private.invoice_stock_internal(p_company uuid,p_invoice uuid) returns void language sql security definer set search_path='' as $$select cane_private.invoice_stock_internal(p_company,p_invoice,null::uuid)$$;

create or replace function cane_private.sales_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare v_id uuid;v_invoice public.sales_invoices%rowtype;s public.operation_settings%rowtype;e public.operation_events%rowtype;v_input jsonb;v_stock jsonb;v_moves jsonb:='[]';v_total numeric:=0;v_cost numeric;v_item uuid;v_journal uuid;v_date date;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant','sales']) then raise exception 'Not authorized';end if;
 perform 1 from public.companies where id=p_company for update;
 v_id:=cane_private.sales_command_base(p_company,p_key,p_command);
 if p_command->>'action'='post' then perform cane_private.invoice_stock_internal(p_company,v_id,nullif(p_command->>'location_id','')::uuid);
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

create or replace function cane_private.sales_extra_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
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
  perform cane_private.invoice_stock_internal(p_company,v_result,nullif(p_command->>'location_id','')::uuid);
  perform cane_private.receipt_post_internal(p_company,(p_command->>'receipt_id')::uuid,v_result,gen_random_uuid(),v_date,i.total::text,p_command->>'method',p_command->>'reference');
  insert into public.pos_sales(id,company_id,invoice_id,receipt_id,date,method,tendered,change,cashier,reference) values(v_id,p_company,v_result,(p_command->>'receipt_id')::uuid,v_date,p_command->>'method',v_tendered,v_change,auth.uid(),trim(p_command->>'reference'));
 elsif op='credit' then
  if not exists(select 1 from public.companies where id=p_company and environment='development') then raise exception 'Credit notes are development-only until tax configuration is approved';end if;
  select * into i from public.sales_invoices where company_id=p_company and id=(p_command->>'invoice_id')::uuid and state='posted';if not found then raise exception 'Posted company invoice required';end if;
  v_date:=(p_command->>'date')::date;if v_date is null or not isfinite(v_date) or v_date<i.invoice_date or v_date>current_date then raise exception 'Use an actual credit date on or after the invoice';end if;
  if jsonb_typeof(p_command->'amount') is distinct from 'string' or coalesce(p_command->>'amount','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' or jsonb_typeof(p_command->'expected_due') is distinct from 'string' or coalesce(p_command->>'expected_due','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Credit and reviewed balance must be exact decimal strings';end if;
  select coalesce(sum(amount),0) into v_paid from public.sales_receipts where company_id=p_company and invoice_id=i.id and reversal_id is null;
  v_paid:=v_paid-coalesce((select sum(refund) from public.sales_returns where company_id=p_company and invoice_id=i.id and reversal_id is null),0);
  select coalesce(sum(amount),0) into v_credit from public.sales_credit_notes where company_id=p_company and invoice_id=i.id and reversal_id is null;
  v_due:=i.total-v_paid-v_credit;v_amount:=(p_command->>'amount')::numeric;
  if v_due<>(p_command->>'expected_due')::numeric then raise exception 'Invoice balance changed; reload and review before crediting';end if;
  if v_amount<=0 or v_amount>v_due then raise exception 'Credit exceeds the unpaid balance or is zero; customer refunds are not supported';end if;
  if length(trim(coalesce(p_command->>'reason',''))) not between 3 and 500 then raise exception 'Explain the credit allowance (3–500 characters)';end if;
  select * into m from public.sales_settings where company_id=p_company;
  j:=cane_private.post_internal(p_company,p_key,v_date,'DEV-CN-'||v_id::text,'Development credit allowance: '||left(trim(p_command->>'reason'),400),jsonb_build_array(jsonb_build_object('account_id',m.revenue,'debit',v_amount::text,'credit','0'),jsonb_build_object('account_id',m.receivable,'debit','0','credit',v_amount::text)),null);
  insert into public.sales_credit_notes(id,company_id,invoice_id,date,reference,reason,amount,journal_id) values(v_id,p_company,i.id,v_date,trim(p_command->>'reference'),trim(p_command->>'reason'),v_amount,j);
 elsif op='reverse_credit' then
  if exists(select 1 from public.sales_returns where company_id=p_company and credit_id=v_id) then raise exception 'Use sales return correction for this stock-linked credit';end if;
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

create or replace function cane_private.operation_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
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
  if op in ('purchase','opening','production','waste','cost_allocation') then perform cane_private.stock_date(p_company,v_date);end if;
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
  elsif op='cost_allocation' then
   select * into v_event from public.operation_events where company_id=p_company and id=(p_command->>'expense_id')::uuid and kind='expense' and reversal_id is null;
   if not found or v_date<v_event.date then raise exception 'Choose an unreversed expense dated on or before allocation';end if;
   v_account:=(v_event.detail->>'expense_account')::uuid;
   if jsonb_typeof(p_command->'amount') is distinct from 'string' or coalesce(p_command->>'amount','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Amount must be a decimal string';end if;
   v_total:=(p_command->>'amount')::numeric;
   if v_total<=0 or v_total>v_event.amount-coalesce((select sum(amount) from public.operation_events where company_id=p_company and kind='cost_allocation' and reversal_id is null and detail->>'expense_id'=v_event.id::text),0) then raise exception 'Allocation exceeds unallocated source expense';end if;
   if coalesce(p_command->>'category','') not in ('labour','overhead') then raise exception 'Choose labour or overhead';end if;
   v_doc:=(p_command->>'batch_id')::uuid;
   select l.* into v_receipt from public.stock_lots l join public.operation_events e on e.id=l.event_id where l.company_id=p_company and e.id=v_doc and e.kind='production' and e.reversal_id is null and l.received_on<=v_date;
   if not found or v_receipt.remaining<>v_receipt.quantity or v_receipt.remaining_value<>v_receipt.value then raise exception 'Allocate only to a complete unused production lot; reverse downstream use first';end if;
   v_lines:=jsonb_build_array(jsonb_build_object('account_id',v_settings.finished,'debit',v_total::text,'credit','0'),jsonb_build_object('account_id',v_account,'debit','0','credit',v_total::text));
   v_detail:=jsonb_build_object('expense_id',v_event.id,'category',p_command->>'category','lot_id',v_receipt.id,'notes',coalesce(p_command->>'notes',''));
   update public.stock_lots set value=value+v_total,remaining_value=remaining_value+v_total where id=v_receipt.id;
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
    v_detail:=cane_private.consume_stock(p_company,v_item.id,v_qty,v_date,op='waste',cane_private.checked_location(p_company,nullif(p_command->>'location_id','')::uuid));v_moves:=v_moves||v_detail;
    select coalesce(sum((x->>'cost')::numeric),0) into v_cost from jsonb_array_elements(v_detail) x;v_total:=v_total+v_cost;
    v_account:=case v_item.kind when 'raw' then v_settings.raw when 'packaging' then v_settings.packaging else v_settings.finished end;
    if v_cost>0 then v_lines:=v_lines||jsonb_build_array(jsonb_build_object('account_id',v_account,'debit','0','credit',v_cost::text));end if;
   end loop;
   if v_total<=0 then raise exception 'Consumed stock must have positive cost';end if;
   v_lines:=v_lines||jsonb_build_array(jsonb_build_object('account_id',case when op='production' then v_settings.finished else v_settings.waste end,'debit',v_total::text,'credit','0'));
   v_detail:=jsonb_build_object('consumed',v_moves,'notes',coalesce(p_command->>'notes',''),'recipe',case when op='production' then to_jsonb(v_recipe)-'company_id' else null end,'actual_inputs',v_data);
   if op='production' then v_detail:=v_detail||jsonb_build_object('inbound',jsonb_build_array(jsonb_build_object('item_id',v_output,'quantity',p_command->>'output_quantity','cost',v_total::text,'lot',trim(p_command->>'lot'),'expiry',p_command->>'expiry')));end if;
  elsif op='reverse' then
   if exists(select 1 from public.operation_events where company_id=p_company and id=(p_command->>'event_id')::uuid and kind in ('sales_return','stock_count','transfer')) then raise exception 'Use the linked return or stock count correction workflow; use linked transfer correction for transfers';end if;
   select * into v_event from public.operation_events where company_id=p_company and id=(p_command->>'event_id')::uuid and reversal_id is null and kind<>'sale';
   if not found then raise exception 'Unreversed operation not found';end if;
   if v_date<v_event.date then raise exception 'Reversal cannot predate the original';end if;
   if exists(select 1 from public.operation_events where company_id=p_company and kind='cost_allocation' and reversal_id is null and (document_id=v_event.id or detail->>'expense_id'=v_event.id::text)) then raise exception 'Reverse labour and overhead allocations before source expense or batch';end if;
   if v_event.kind='cost_allocation' then
    perform cane_private.stock_date(p_company,v_date);
    select * into v_receipt from public.stock_lots where company_id=p_company and id=(v_event.detail->>'lot_id')::uuid;
    if v_receipt.remaining<>v_receipt.quantity or v_receipt.remaining_value<>v_receipt.value then raise exception 'Allocated output stock has been used; reverse downstream movements first';end if;
    update public.stock_lots set value=value-v_event.amount,remaining_value=remaining_value-v_event.amount where id=v_receipt.id;
   end if;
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
   insert into public.operation_events(id,company_id,kind,reference,date,due_date,supplier_id,document_id,amount,detail,journal_id) values(v_id,p_company,op,trim(p_command->>'reference'),v_date,v_due,v_supplier,v_doc,v_total,v_detail||jsonb_build_object('location_id',case when op in ('purchase','opening','production','waste') then cane_private.checked_location(p_company,nullif(p_command->>'location_id','')::uuid) else null end),v_journal);
   for v_input in select value from jsonb_array_elements(coalesce(v_detail->'inbound','[]')) loop
    insert into public.stock_lots(company_id,item_id,event_id,code,received_on,expires_on,quantity,remaining,value,remaining_value,location_id) values(p_company,(v_input->>'item_id')::uuid,v_id,v_input->>'lot',v_date,nullif(v_input->>'expiry','')::date,(v_input->>'quantity')::numeric,(v_input->>'quantity')::numeric,(v_input->>'cost')::numeric,(v_input->>'cost')::numeric,cane_private.checked_location(p_company,nullif(p_command->>'location_id','')::uuid));
   end loop;
  end if;
 end if;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'operations.'||op,v_id,jsonb_build_object('request_key',p_key));
 insert into cane_private.operation_requests values(p_company,p_key,p_command,v_id);return v_id;
end $$;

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
   perform cane_private.operation_command(p_company,p_key,jsonb_build_object('action','purchase','id',v_result,'date',p_command->>'date','due_date',p_command->>'due_date','reference',p_command->>'reference','supplier_id',d.party_id,'notes','Purchase order '||d.reference||' '||coalesce(p_command->>'notes',''),'lines',p_command->'lines','location_id',p_command->>'location_id'));
  else
   if coalesce(p_command->>'output_quantity','')<>trunc(d.quantity)::text then raise exception 'Complete the planned quantity; split orders before issue if needed';end if;
   perform cane_private.operation_command(p_company,p_key,jsonb_build_object('action','production','id',v_result,'date',p_command->>'date','reference',p_command->>'reference','recipe_id',d.recipe_id,'recipe_version',(d.recipe_snapshot->>'version')::integer,'output_quantity',p_command->>'output_quantity','lot',p_command->>'lot','expiry',p_command->>'expiry','inputs',p_command->'inputs','notes',p_command->>'notes','location_id',p_command->>'location_id'));
  end if;
  update public.business_documents set state='converted',converted_id=v_result,version=version+1 where id=v_id;
 else raise exception 'Unknown planning action';end if;
 v_result:=coalesce(v_result,v_id);
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'planning.'||v_kind||'.'||v_action,v_id,jsonb_build_object('request_key',p_key,'result_id',v_result,'reason',p_command->>'reason'));
 insert into cane_private.planning_requests values(p_company,p_key,p_command,v_result);return v_result;
end; $$;

create or replace function cane_private.return_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare op text:=p_command->>'action';rid uuid:=(p_command->>'id')::uuid;req cane_private.return_requests;i public.sales_invoices;ret public.sales_returns;sm public.sales_settings;om public.operation_settings;sale public.operation_events;ev public.operation_events;lot public.stock_lots;
 d date:=(p_command->>'date')::date;allowed text[];line jsonb;oldline jsonb;move record;alloc jsonb;allocs jsonb;lines jsonb:='[]';inbound jsonb:='[]';qty numeric;need numeric;sold_qty numeric;previous_qty numeric;previous_cost numeric;take_qty numeric;take_cost numeric;price numeric;total numeric:=0;cost numeric:=0;paid numeric;credited numeric;due numeric;refund numeric;money uuid;credit uuid:=gen_random_uuid();event uuid:=gen_random_uuid();cj uuid;sj uuid;fj uuid;rj uuid;rs uuid;rf uuid;code text;item uuid;seen uuid[]:='{}';product uuid;prior jsonb;field text;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Finance access required for sales returns';end if;
 if p_key is null or rid is null or op is null or octet_length(p_command::text)>30000 then raise exception 'Invalid return command';end if;
 allowed:=array['action','id','date','reason'];
 if op='return' then allowed:=allowed||array['location_id','invoice_id','reference','disposition','lines','method','expected_due','expected_refund','confirmed'];
 elsif op<>'reverse_return' then raise exception 'Unknown return action';end if;
 if exists(select 1 from jsonb_object_keys(p_command) k where not(k=any(allowed))) then raise exception 'Unexpected return field';end if;
 perform 1 from public.companies where id=p_company and environment='development' for update;if not found then raise exception 'Returns are development-only until production accounting is approved';end if;
 select * into req from cane_private.return_requests where company_id=p_company and key=p_key;
 if found then if req.request<>p_command then raise exception 'Return retry key conflicts';end if;return req.result;end if;
 if op='return' and ((select count(*) from public.sales_returns where company_id=p_company)>=2000 or (select count(*) from cane_private.return_requests where company_id=p_company)>=8000) then raise exception 'Sales return capacity reached; pagination required';end if;
 if d is null or not isfinite(d) or d>current_date or length(trim(coalesce(p_command->>'reason',''))) not between 3 and 400 then raise exception 'Use an actual date and explain the return/correction (3–400 characters)';end if;
 perform cane_private.stock_date(p_company,d);
 select * into sm from public.sales_settings where company_id=p_company;select * into om from public.operation_settings where company_id=p_company;
 if sm.company_id is null or om.company_id is null then raise exception 'Configure sales and stock mappings first';end if;
 if op='return' then
  if p_command->>'confirmed' is distinct from 'true' then raise exception 'Confirm inspected goods, customer credit and any refund already paid';end if;
  if p_command->>'disposition' not in ('restock','discard') or p_command->>'disposition' is null then raise exception 'Choose inspected restock or discard';end if;
  select * into i from public.sales_invoices where company_id=p_company and id=(p_command->>'invoice_id')::uuid and state='posted';if not found then raise exception 'Posted company invoice required';end if;
  select * into sale from public.operation_events where company_id=p_company and document_id=i.id and kind='sale' and reversal_id is null;if not found then raise exception 'Original unreversed stock-linked sale required';end if;
  if d<i.invoice_date or exists(select 1 from public.sales_receipts r left join public.journals j on j.company_id=r.company_id and j.id=r.reversal_id where r.company_id=p_company and r.invoice_id=i.id and (r.receipt_date>d or j.posting_date>d)) or exists(select 1 from public.sales_credit_notes c left join public.journals j on j.company_id=c.company_id and j.id=c.reversal_id where c.company_id=p_company and c.invoice_id=i.id and (c.date>d or j.posting_date>d)) or exists(select 1 from public.sales_returns r left join public.journals j on j.company_id=r.company_id and j.id=r.reversal_id where r.company_id=p_company and r.invoice_id=i.id and (r.date>d or j.posting_date>d)) then raise exception 'Return date must follow the invoice and its latest settlement or correction';end if;
  select coalesce(sum(amount),0) into paid from public.sales_receipts where company_id=p_company and invoice_id=i.id and reversal_id is null;
  paid:=paid-coalesce((select sum(r.refund) from public.sales_returns r where r.company_id=p_company and r.invoice_id=i.id and r.reversal_id is null),0);
  select coalesce(sum(amount),0) into credited from public.sales_credit_notes where company_id=p_company and invoice_id=i.id and reversal_id is null;due:=i.total-paid-credited;
  if jsonb_typeof(p_command->'lines') is distinct from 'array' then raise exception 'Return lines required';end if;
  if jsonb_array_length(p_command->'lines') not between 1 and 50 then raise exception 'Use 1–50 return products';end if;
  for line in select value from jsonb_array_elements(p_command->'lines') loop
   if exists(select 1 from jsonb_object_keys(line) k where k not in ('product_id','quantity','source_index')) then raise exception 'Return lines accept product, source index and quantity only';end if;
   if coalesce(line->>'source_index','') !~ '^[1-9][0-9]{0,5}$' then raise exception 'Select the inspected original sold batch';end if;
   product:=(line->>'product_id')::uuid;
   if product is null or product=any(seen) or coalesce(line->>'quantity','') !~ '^[1-9][0-9]{0,5}$' then raise exception 'Use each product once and whole bottle quantities from 1 to 999999';end if;seen:=array_append(seen,product);qty:=(line->>'quantity')::numeric;need:=qty;
   select coalesce(sum((x->>'quantity')::numeric),0),min((x->>'price')::numeric) into sold_qty,price from jsonb_array_elements(i.lines) x where x->>'product_id'=product::text;
   if sold_qty=0 then raise exception 'Product was not on this invoice';end if;
   select coalesce(sum((x->>'quantity')::numeric),0) into previous_qty from public.sales_returns r cross join lateral jsonb_array_elements(r.lines) x where r.company_id=p_company and r.invoice_id=i.id and r.reversal_id is null and x->>'product_id'=product::text;
   if qty>sold_qty-previous_qty then raise exception 'Return exceeds the remaining sold quantity';end if;
   allocs:='[]';
   for move in select x.value as data,x.ordinality as ordinal from jsonb_array_elements(sale.detail->'consumed') with ordinality x join public.stock_items si on si.company_id=p_company and si.id=(x.value->>'item_id')::uuid where si.product_id=product and x.ordinality=(line->>'source_index')::integer order by x.ordinality loop
    select coalesce(sum((a->>'quantity')::numeric),0),coalesce(sum((a->>'cost')::numeric),0) into previous_qty,previous_cost from public.sales_returns r cross join lateral jsonb_array_elements(r.lines) l cross join lateral jsonb_array_elements(l->'allocations') a where r.company_id=p_company and r.invoice_id=i.id and r.reversal_id is null and (a->>'source_index')::integer=move.ordinal;
    take_qty:=least(need,(move.data->>'quantity')::numeric-previous_qty);if take_qty<=0 then continue;end if;
    take_cost:=round((previous_qty+take_qty)*(move.data->>'cost')::numeric/(move.data->>'quantity')::numeric,4)-previous_cost;
    select * into lot from public.stock_lots where company_id=p_company and id=(move.data->>'lot_id')::uuid;
    if p_command->>'disposition'='restock' and lot.expires_on<d then raise exception 'Expired goods cannot be restocked; use inspected discard';end if;
    code:='RET-'||rid::text||'-'||move.ordinal::text;
    allocs:=allocs||jsonb_build_array(jsonb_build_object('source_index',move.ordinal,'source_lot',lot.id,'item_id',lot.item_id,'quantity',take_qty::text,'cost',take_cost::text,'return_lot',case when p_command->>'disposition'='restock' then code else null end));
    if p_command->>'disposition'='restock' then
     cost:=cost+take_cost;inbound:=inbound||jsonb_build_array(jsonb_build_object('item_id',lot.item_id,'quantity',take_qty::text,'cost',take_cost::text,'lot',code,'expiry',lot.expires_on,'source_lot',lot.id));
    end if;need:=need-take_qty;exit when need=0;
   end loop;
   if need<>0 then raise exception 'Return exceeds the selected original sold batch quantity or its trace is unavailable';end if;
   total:=total+price*qty;
   lines:=lines||jsonb_build_array(jsonb_build_object('product_id',product,'quantity',qty::text,'price',price::text,'amount',(price*qty)::text,'allocations',allocs));
  end loop;
  if total>i.total-credited then raise exception 'Return overlaps existing credits; review or reverse the allowance first';end if;
  refund:=greatest(total-due,0);
  foreach field in array array['expected_due','expected_refund'] loop
   if jsonb_typeof(p_command->field) is distinct from 'string' or coalesce(p_command->>field,'') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Review exact due and refund decimal strings';end if;
  end loop;
  if (p_command->>'expected_due')::numeric<>due or (p_command->>'expected_refund')::numeric<>refund then raise exception 'Invoice balance or refund changed; reload and review';end if;
  if refund>0 then
   money:=case p_command->>'method' when 'cash' then sm.cash when 'bank' then sm.bank when 'mobile_money' then sm.mobile_money end;if money is null then raise exception 'Choose the actual refund payment method';end if;
  end if;
  if (select count(*) from public.operation_events where company_id=p_company)>=2000 or (select count(*) from public.stock_lots where company_id=p_company)+jsonb_array_length(inbound)>3000 or (select count(*) from public.sales_credit_notes where company_id=p_company)>=5000 then raise exception 'Return would exceed workspace capacity; managed reporting required';end if;
  cj:=cane_private.post_internal(p_company,gen_random_uuid(),d,'DEV-RET-'||rid::text,'Development sales return: '||trim(p_command->>'reason'),jsonb_build_array(jsonb_build_object('account_id',sm.revenue,'debit',total::text,'credit','0'),jsonb_build_object('account_id',sm.receivable,'debit','0','credit',total::text)),null);
  insert into public.sales_credit_notes(id,company_id,invoice_id,date,reference,reason,amount,journal_id) values(credit,p_company,i.id,d,trim(p_command->>'reference'),trim(p_command->>'reason'),total,cj);
  if cost>0 then sj:=cane_private.post_internal(p_company,gen_random_uuid(),d,'DEV-RET-COST-'||rid::text,'Return of original sold stock cost',jsonb_build_array(jsonb_build_object('account_id',om.finished,'debit',cost::text,'credit','0'),jsonb_build_object('account_id',om.cogs,'debit','0','credit',cost::text)),null);else sj:=cj;end if;
  insert into public.operation_events(id,company_id,kind,reference,date,document_id,amount,detail,journal_id) values(event,p_company,'sales_return','RET-'||rid::text,d,i.id,cost,jsonb_build_object('return_id',rid,'inbound',inbound,'disposition',p_command->>'disposition'),sj);
  for line in select value from jsonb_array_elements(inbound) loop
   insert into public.stock_lots(company_id,item_id,event_id,code,received_on,expires_on,quantity,remaining,value,remaining_value,location_id,source_lot_id) values(p_company,(line->>'item_id')::uuid,event,line->>'lot',d,(line->>'expiry')::date,(line->>'quantity')::numeric,(line->>'quantity')::numeric,(line->>'cost')::numeric,(line->>'cost')::numeric,cane_private.checked_location(p_company,nullif(p_command->>'location_id','')::uuid),(line->>'source_lot')::uuid);
  end loop;
  if refund>0 then fj:=cane_private.post_internal(p_company,gen_random_uuid(),d,'DEV-RFD-'||rid::text,'Development refund already paid',jsonb_build_array(jsonb_build_object('account_id',sm.receivable,'debit',refund::text,'credit','0'),jsonb_build_object('account_id',money,'debit','0','credit',refund::text)),null);end if;
  insert into public.sales_returns(id,company_id,invoice_id,date,reference,reason,disposition,lines,amount,cost,refund,method,credit_id,event_id,refund_journal_id,created_by,return_number) values(rid,p_company,i.id,d,trim(p_command->>'reference'),trim(p_command->>'reason'),p_command->>'disposition',lines,total,cost,refund,case when refund>0 then p_command->>'method' else null end,credit,event,fj,auth.uid(),(select coalesce(max(return_number),0)+1 from public.sales_returns where company_id=p_company and invoice_id=i.id));
 else
  select * into ret from public.sales_returns where company_id=p_company and id=rid and reversal_id is null;if not found then raise exception 'Unreversed company return required';end if;
  if d<ret.date or exists(select 1 from public.sales_returns r where r.company_id=p_company and r.invoice_id=ret.invoice_id and r.reversal_id is null and r.return_number>ret.return_number) then raise exception 'Reverse later returns first and use a correction date on or after the return';end if;
  if exists(select 1 from public.stock_lots where company_id=p_company and event_id=ret.event_id and (remaining<>quantity or remaining_value<>value)) then raise exception 'Returned stock has been used; reverse downstream movements first';end if;
  select * into ev from public.operation_events where company_id=p_company and id=ret.event_id;
  select journal_id into cj from public.sales_credit_notes where company_id=p_company and id=ret.credit_id;
  rj:=cane_private.operation_reverse(p_company,cj,d,p_command->>'reason');
  if ev.journal_id=cj then rs:=rj;else rs:=cane_private.operation_reverse(p_company,ev.journal_id,d,p_command->>'reason');end if;
  if ret.refund_journal_id is not null then rf:=cane_private.operation_reverse(p_company,ret.refund_journal_id,d,p_command->>'reason');end if;
  update public.stock_lots set remaining=0,remaining_value=0 where company_id=p_company and event_id=ret.event_id;
  update public.operation_events set reversal_id=rs where company_id=p_company and id=ret.event_id;
  update public.sales_credit_notes set reversal_id=rj where company_id=p_company and id=ret.credit_id;
  update public.sales_returns set reversal_id=rj,refund_reversal_id=rf where company_id=p_company and id=rid;
 end if;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'sales_return.'||op,rid,jsonb_build_object('request_key',p_key,'reason',p_command->>'reason'));
 insert into cane_private.return_requests values(p_company,p_key,p_command,rid);return rid;
end$$;

create or replace function cane_private.count_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare op text:=p_command->>'action';rid uuid:=(p_command->>'id')::uuid;role_name text;req cane_private.count_requests;rec public.stock_counts;lot public.stock_lots;item public.stock_items;settings public.operation_settings;event public.operation_events;
 allowed text[];line jsonb;v_lines jsonb:='[]';seen uuid[]:='{}';costs jsonb;entry jsonb;d date;counted numeric;delta numeric;cost numeric;total numeric:=0;unit_cost numeric;variance uuid;inventory uuid;journal uuid;eid uuid:=gen_random_uuid();inbound jsonb:='[]';consumed jsonb:='[]';journal_lines jsonb:='[]';n integer:=0;changed integer:=0;lot_id uuid;
begin
 select role into role_name from public.memberships where company_id=p_company and user_id=auth.uid();
 if role_name is null or role_name not in ('administrator','accountant','inventory') then raise exception 'Inventory count access required';end if;
 if op='settings' and role_name<>'administrator' then raise exception 'Administrator required for count mappings';end if;
 if op in ('approve','reverse') and role_name not in ('administrator','accountant') then raise exception 'Finance reviewer required';end if;
 if p_key is null or rid is null or op is null or octet_length(p_command::text)>40000 then raise exception 'Invalid stock count command';end if;
 allowed:=array['action','id'];
 if op='settings' then allowed:=allowed||array['variance_account'];
 elsif op='save' then allowed:=allowed||array['version','reference','date','notes','lines'];
 elsif op in ('submit','cancel') then allowed:=allowed||array['version','reason'];
 elsif op='approve' then allowed:=allowed||array['version','gain_costs','reason','confirmed'];
 elsif op='reverse' then allowed:=allowed||array['version','date','reason'];else raise exception 'Unknown count action';end if;
 if exists(select 1 from jsonb_object_keys(p_command) k where not(k=any(allowed))) then raise exception 'Unexpected stock count field';end if;
 perform 1 from public.companies where id=p_company and environment='development' for update;if not found then raise exception 'Stock counts are development-only until production approval';end if;
 if op<>'settings' then
  select * into rec from public.stock_counts where company_id=p_company and id=rid;
  if rec.id is null and op<>'save' then raise exception 'Company count required';end if;
  if op in ('save','submit') and rec.id is not null and rec.reported_by<>auth.uid() then raise exception 'Only the reporting worker can edit or submit this count';end if;
  if op='cancel' and role_name='inventory' and rec.reported_by<>auth.uid() then raise exception 'Only the reporting worker can withdraw this count';end if;
  if op in ('approve','reverse') and (rec.reported_by=auth.uid() or rec.submitted_by=auth.uid()) then raise exception 'A different finance reviewer must approve or correct this count';end if;
 end if;
 select * into req from cane_private.count_requests where company_id=p_company and key=p_key;if found then if req.request<>p_command then raise exception 'Count retry key conflicts';end if;return req.result;end if;
 if op='settings' then
  variance:=(p_command->>'variance_account')::uuid;
  if rid<>p_company or not exists(select 1 from public.accounts where company_id=p_company and id=variance and active and kind='Expense') then raise exception 'Choose an active company expense account for reviewed count variances';end if;
  if exists(select 1 from public.stock_counts where company_id=p_company and event_id is not null) then raise exception 'Count mappings freeze after the first adjustment';end if;
  insert into public.inventory_control_settings values(p_company,variance) on conflict(company_id) do update set variance_account=excluded.variance_account;
 else
  if coalesce(rec.version,0) is distinct from (p_command->>'version')::integer then raise exception 'Stock count changed; reload';end if;
  if op='save' then
   if rec.id is not null and rec.state<>'draft' then raise exception 'Only draft counts can be edited';end if;
   if rec.id is null and (select count(*) from public.stock_counts where company_id=p_company)>=200 then raise exception 'Stock count capacity reached; managed reporting required';end if;
   if (select count(*) from cane_private.count_requests where company_id=p_company)>=8000 then raise exception 'Count request capacity reached';end if;
   d:=(p_command->>'date')::date;perform cane_private.stock_date(p_company,d);
   if jsonb_typeof(p_command->'lines') is distinct from 'array' then raise exception 'Count lines required';end if;
   if jsonb_array_length(p_command->'lines') not between 1 and 40 then raise exception 'Count 1–40 distinct lots per record';end if;
   for line in select value from jsonb_array_elements(p_command->'lines') loop
    if exists(select 1 from jsonb_object_keys(line) k where k not in ('lot_id','expected_remaining','counted')) then raise exception 'Count lines accept lot, expected quantity and physical count only';end if;
    lot_id:=(line->>'lot_id')::uuid;if lot_id is null or lot_id=any(seen) then raise exception 'Select each company lot once';end if;seen:=array_append(seen,lot_id);
    select * into lot from public.stock_lots where company_id=p_company and id=lot_id;if not found then raise exception 'Company stock lot required';end if;
    select * into item from public.stock_items where company_id=p_company and id=lot.item_id;
    if jsonb_typeof(line->'expected_remaining') is distinct from 'string' or coalesce(line->>'expected_remaining','') !~ '^(0|[1-9][0-9]{0,8})(\.[0-9]{1,4})?$' or (line->>'expected_remaining')::numeric<>lot.remaining then raise exception 'Lot quantity changed; reload and recount';end if;
    if jsonb_typeof(line->'counted') is distinct from 'string' or coalesce(line->>'counted','') !~ '^(0|[1-9][0-9]{0,8})(\.[0-9]{1,4})?$' then raise exception 'Use a physical quantity with up to four decimals';end if;
    counted:=(line->>'counted')::numeric;if item.unit='piece' and counted<>trunc(counted) then raise exception 'Piece counts must be whole numbers';end if;
    v_lines:=v_lines||jsonb_build_array(jsonb_build_object('lot_id',lot.id,'item_id',lot.item_id,'code',lot.code,'location_id',lot.location_id,'expiry',lot.expires_on,'expected_remaining',lot.remaining::text,'expected_value',lot.remaining_value::text,'counted',counted::text));
   end loop;
   insert into public.stock_counts(id,company_id,reference,date,notes,lines,reported_by) values(rid,p_company,trim(p_command->>'reference'),d,trim(p_command->>'notes'),v_lines,auth.uid()) on conflict(id) do update set reference=excluded.reference,date=excluded.date,notes=excluded.notes,lines=excluded.lines,version=stock_counts.version+1 where stock_counts.company_id=p_company and stock_counts.state='draft';
   get diagnostics n=row_count;if n<>1 then raise exception 'Stock count identifier unavailable';end if;
  elsif op in ('submit','approve') then
   if (op='submit' and rec.state<>'draft') or (op='approve' and rec.state<>'submitted') then raise exception 'Count state changed; reload';end if;
   perform cane_private.stock_date(p_company,rec.date);
   for line in select value from jsonb_array_elements(rec.lines) loop
    select * into lot from public.stock_lots where company_id=p_company and id=(line->>'lot_id')::uuid;
    if lot.remaining is distinct from (line->>'expected_remaining')::numeric or lot.remaining_value is distinct from (line->>'expected_value')::numeric then raise exception 'Stock quantity or cost changed; withdraw and recount before approval';end if;
   end loop;
   if op='submit' then update public.stock_counts set state='submitted',submitted_by=auth.uid(),version=version+1 where company_id=p_company and id=rid;
   else
    if p_command->>'confirmed' is distinct from 'true' or length(trim(coalesce(p_command->>'reason',''))) not between 3 and 400 then raise exception 'Confirm the independently reviewed count, costs and adjustment reason';end if;
    costs:=p_command->'gain_costs';if jsonb_typeof(costs) is distinct from 'array' or jsonb_array_length(costs)>40 then raise exception 'Reviewed gain costs must be an array';end if;
    if exists(select 1 from jsonb_array_elements(costs) x group by x->>'lot_id' having count(*)>1) then raise exception 'Supply each gain cost once';end if;
    if exists(select 1 from jsonb_array_elements(costs) x where exists(select 1 from jsonb_object_keys(x) k where k not in ('lot_id','unit_cost')) or not exists(select 1 from jsonb_array_elements(rec.lines) l where l->>'lot_id'=x->>'lot_id' and (l->>'counted')::numeric>(l->>'expected_remaining')::numeric)) then raise exception 'Gain costs must refer only to positive counted differences';end if;
    select variance_account into variance from public.inventory_control_settings where company_id=p_company;if variance is null then raise exception 'Administrator must configure the count variance account';end if;
    select * into settings from public.operation_settings where company_id=p_company;if not found then raise exception 'Stock mappings required';end if;
    for line in select value from jsonb_array_elements(rec.lines) loop
     n:=n+1;delta:=(line->>'counted')::numeric-(line->>'expected_remaining')::numeric;select * into lot from public.stock_lots where company_id=p_company and id=(line->>'lot_id')::uuid;select * into item from public.stock_items where company_id=p_company and id=lot.item_id;
     inventory:=case item.kind when 'raw' then settings.raw when 'packaging' then settings.packaging else settings.finished end;cost:=0;
     if delta<0 then
      changed:=changed+1;cost:=case when -delta=lot.remaining then lot.remaining_value else round(lot.remaining_value*(-delta)/lot.remaining,4) end;
      update public.stock_lots set remaining=remaining+delta,remaining_value=remaining_value-cost where company_id=p_company and id=lot.id;
      consumed:=consumed||jsonb_build_array(jsonb_build_object('lot_id',lot.id,'item_id',lot.item_id,'quantity',(-delta)::text,'cost',cost::text));
      if cost>0 then journal_lines:=journal_lines||jsonb_build_array(jsonb_build_object('account_id',variance,'debit',cost::text,'credit','0'),jsonb_build_object('account_id',inventory,'debit','0','credit',cost::text));end if;
     elsif delta>0 then
      changed:=changed+1;select value into entry from jsonb_array_elements(costs) where value->>'lot_id'=lot.id::text;
      if entry is null or jsonb_typeof(entry->'unit_cost') is distinct from 'string' or coalesce(entry->>'unit_cost','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Supply a reviewed positive unit cost for each counted gain';end if;unit_cost:=(entry->>'unit_cost')::numeric;cost:=round(delta*unit_cost,4);
      if unit_cost<=0 or cost<=0 then raise exception 'Reviewed found-stock value must be positive';end if;
      if lot.expires_on<rec.date then raise exception 'Do not create usable expired found stock; review disposal separately';end if;
      inbound:=inbound||jsonb_build_array(jsonb_build_object('item_id',lot.item_id,'quantity',delta::text,'cost',cost::text,'lot','COUNT-'||rid::text||'-'||n::text,'expiry',lot.expires_on,'source_lot',lot.id));
      journal_lines:=journal_lines||jsonb_build_array(jsonb_build_object('account_id',inventory,'debit',cost::text,'credit','0'),jsonb_build_object('account_id',variance,'debit','0','credit',cost::text));
     end if;
     total:=total+cost;v_lines:=v_lines||jsonb_build_array(line||jsonb_build_object('adjustment',delta::text,'cost',cost::text,'unit_cost',case when delta>0 then unit_cost::text else null end));
    end loop;
    if changed>0 and total=0 then raise exception 'Zero-valued stock differences need a reviewed valuation workflow; no artificial journal is posted';end if;
    if changed>0 then
     if (select count(*) from public.operation_events where company_id=p_company)>=2000 or (select count(*) from public.stock_lots where company_id=p_company)+jsonb_array_length(inbound)>3000 then raise exception 'Count would exceed workspace capacity';end if;
     journal:=cane_private.post_internal(p_company,gen_random_uuid(),rec.date,'DEV-COUNT-'||rid::text,'Reviewed stock count: '||trim(p_command->>'reason'),journal_lines,null);
     insert into public.operation_events(id,company_id,kind,reference,date,amount,detail,journal_id) values(eid,p_company,'stock_count','COUNT-'||rid::text,rec.date,total,jsonb_build_object('count_id',rid,'inbound',inbound,'consumed',consumed,'notes',rec.notes),journal);
     for line in select value from jsonb_array_elements(inbound) loop insert into public.stock_lots(company_id,item_id,event_id,code,received_on,expires_on,quantity,remaining,value,remaining_value,location_id,source_lot_id) values(p_company,(line->>'item_id')::uuid,eid,line->>'lot',rec.date,(line->>'expiry')::date,(line->>'quantity')::numeric,(line->>'quantity')::numeric,(line->>'cost')::numeric,(line->>'cost')::numeric,cane_private.checked_location(p_company,(select location_id from public.stock_lots where company_id=p_company and id=(line->>'source_lot')::uuid)),(line->>'source_lot')::uuid);end loop;
    else eid:=null;end if;
    update public.stock_counts set state='posted',lines=v_lines,event_id=eid,reviewed_by=auth.uid(),reviewed_at=now(),review_note=trim(p_command->>'reason'),version=version+1 where company_id=p_company and id=rid;
   end if;
  elsif op='cancel' then
   if rec.state not in ('draft','submitted') or length(trim(coalesce(p_command->>'reason',''))) not between 3 and 400 then raise exception 'Only unposted counts can be withdrawn, with a reason';end if;
   update public.stock_counts set state='cancelled',reviewed_by=auth.uid(),reviewed_at=now(),review_note=trim(p_command->>'reason'),version=version+1 where company_id=p_company and id=rid;
  else
   if rec.state<>'posted' or rec.event_id is null then raise exception 'Posted adjustment required; an unchanged count has no financial reversal';end if;
   d:=(p_command->>'date')::date;perform cane_private.stock_date(p_company,d);if d<rec.date then raise exception 'Correction cannot predate the count';end if;
   if exists(select 1 from public.stock_lots where company_id=p_company and event_id=rec.event_id and (remaining<>quantity or remaining_value<>value)) then raise exception 'Found stock has been used; reverse downstream movements first';end if;
   select * into event from public.operation_events where company_id=p_company and id=rec.event_id and reversal_id is null;if not found then raise exception 'Unreversed count adjustment required';end if;
   journal:=cane_private.operation_reverse(p_company,event.journal_id,d,p_command->>'reason');
   update public.stock_lots set remaining=0,remaining_value=0 where company_id=p_company and event_id=rec.event_id;
   for line in select value from jsonb_array_elements(event.detail->'consumed') loop update public.stock_lots set remaining=remaining+(line->>'quantity')::numeric,remaining_value=remaining_value+(line->>'cost')::numeric where company_id=p_company and id=(line->>'lot_id')::uuid;end loop;
   update public.operation_events set reversal_id=journal where company_id=p_company and id=rec.event_id;
   update public.stock_counts set state='reversed',corrected_by=auth.uid(),corrected_at=now(),correction_note=trim(p_command->>'reason'),version=version+1 where company_id=p_company and id=rid;
  end if;
 end if;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'stock_count.'||op,rid,jsonb_build_object('request_key',p_key,'reason',p_command->>'reason','version',p_command->>'version'));
 insert into cane_private.count_requests values(p_company,p_key,p_command,rid);return rid;
end$$;

create or replace function cane_private.operation_snapshot(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$ declare f boolean:=cane_private.has_role(p_company,array['administrator','accountant']);begin
 if not cane_private.has_role(p_company,array['administrator','accountant','inventory','production']) then raise exception 'Not authorized';end if;
 if (select count(*) from public.operation_events where company_id=p_company)>2000 or (select count(*) from public.stock_lots where company_id=p_company)>3000 or (select count(*) from public.stock_items where company_id=p_company)>1000 or (select count(*) from public.suppliers where company_id=p_company)>1000 or (select count(*) from public.recipes where company_id=p_company)>500 then raise exception 'Operational snapshot limit reached; pagination required';end if;
 return jsonb_build_object('locations',cane_private.location_choices(p_company),
 'suppliers',case when f then coalesce((select jsonb_agg(to_jsonb(x)-'company_id' order by x.name) from public.suppliers x where company_id=p_company),'[]') else '[]'::jsonb end,
 'items',coalesce((select jsonb_agg((to_jsonb(x)-array['company_id','minimum'])||jsonb_build_object('minimum',x.minimum::text,'on_hand',coalesce((select sum(remaining) from public.stock_lots where company_id=p_company and item_id=x.id),0)::text) order by x.name) from public.stock_items x where x.company_id=p_company),'[]'),
 'lots',coalesce((select jsonb_agg((to_jsonb(x)-array['company_id','quantity','remaining','value','remaining_value'])||jsonb_build_object('quantity',x.quantity::text,'remaining',x.remaining::text,'value',case when f then x.value::text else null end,'remaining_value',case when f then x.remaining_value::text else null end) order by x.expires_on nulls last,x.received_on,x.id) from public.stock_lots x where company_id=p_company),'[]'),
 'recipes',coalesce((select jsonb_agg(to_jsonb(x)-'company_id' order by x.name) from public.recipes x where company_id=p_company),'[]'),
 'events',coalesce((select jsonb_agg((to_jsonb(x)-array['company_id','amount','detail'])||jsonb_build_object('amount',case when f then x.amount::text else null end,'detail',case when f then x.detail||jsonb_build_object('reversed_on',coalesce(x.transfer_reversed_on,(select posting_date from public.journals where company_id=p_company and id=x.reversal_id))) else jsonb_build_object('recipe',x.detail->'recipe','reversed_on',coalesce(x.transfer_reversed_on,(select posting_date from public.journals where company_id=p_company and id=x.reversal_id)),'notes',x.detail->>'notes','actual_inputs',x.detail->'actual_inputs','inbound',(select jsonb_agg(i-'cost') from jsonb_array_elements(coalesce(x.detail->'inbound','[]')) i)) end,'paid',case when f then coalesce((select sum(amount) from public.operation_events where company_id=p_company and kind='payment' and document_id=x.id and reversal_id is null),0)::text else null end) order by x.date desc,x.created_at desc) from public.operation_events x where x.company_id=p_company and (f or x.kind='production')),'[]'),
 'settings',case when f then (select to_jsonb(x)-'company_id' from public.operation_settings x where company_id=p_company) else null end,
 'accounts',case when f then coalesce((select jsonb_agg(jsonb_build_object('id',id,'code',code,'name',name,'kind',kind) order by code) from public.accounts where company_id=p_company and active),'[]') else '[]'::jsonb end,
 'products',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'sku',sku,'size_ml',size_ml) order by name,size_ml) from public.products where company_id=p_company),'[]'));
end $$;

create or replace function cane_private.sales_snapshot_base(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_result jsonb; begin
 if not cane_private.has_role(p_company,array['administrator','accountant','sales']) then raise exception 'Not authorized'; end if;
 if (select count(*) from public.customers where company_id=p_company)>1000 or (select count(*) from public.products where company_id=p_company)>1000
 or (select count(*) from public.sales_invoices where company_id=p_company)>1000 or (select count(*) from public.sales_receipts where company_id=p_company)>5000 then raise exception 'Sales workspace limit reached; paginated reporting required'; end if;
 select jsonb_build_object('locations',cane_private.location_choices(p_company),
 'customers',coalesce((select jsonb_agg(to_jsonb(c)-'company_id' order by c.name,c.id) from public.customers c where c.company_id=p_company),'[]'),
 'products',coalesce((select jsonb_agg((to_jsonb(p)-array['company_id','price','wholesale_price'])||jsonb_build_object('price',p.price::text,'wholesale_price',p.wholesale_price::text) order by p.name,p.size_ml,p.id) from public.products p where p.company_id=p_company),'[]'),
 'invoices',coalesce((select jsonb_agg((to_jsonb(i)-array['company_id','total'])||jsonb_build_object('total',i.total::text,'credited',coalesce((select sum(amount) from public.sales_credit_notes cn where cn.company_id=p_company and cn.invoice_id=i.id and cn.reversal_id is null),0)::text,'paid',(coalesce((select sum(r.amount) from public.sales_receipts r where r.company_id=p_company and r.invoice_id=i.id and r.reversal_id is null),0)-coalesce((select sum(r.refund) from public.sales_returns r where r.company_id=p_company and r.invoice_id=i.id and r.reversal_id is null),0))::text) order by i.invoice_date desc,i.id) from public.sales_invoices i where i.company_id=p_company),'[]'),
 'receipts',coalesce((select jsonb_agg((to_jsonb(r)-array['company_id','amount'])||jsonb_build_object('amount',r.amount::text) order by r.receipt_date desc,r.id) from public.sales_receipts r where r.company_id=p_company),'[]'),
 'settings',(select to_jsonb(s)-array['company_id','next_number'] from public.sales_settings s where s.company_id=p_company),
 'accounts',case when cane_private.has_role(p_company,array['administrator','accountant']) then coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'code',a.code,'name',a.name,'kind',a.kind) order by a.code) from public.accounts a where a.company_id=p_company and a.active),'[]') else '[]'::jsonb end
 ) into v_result;
 if (select count(*) from public.sales_credit_notes where company_id=p_company)>5000 or (select count(*) from public.pos_sales where company_id=p_company)>2000 or (select count(*) from public.sales_schedules where company_id=p_company)>1000 or (select count(*) from public.sales_schedule_occurrences where company_id=p_company)>5000 then raise exception 'Sales workflow limit reached; paginated reporting required';end if;
 if (select count(*) from public.sales_returns where company_id=p_company)>2000 then raise exception 'Sales returns snapshot limit reached';end if;
 return v_result||jsonb_build_object(
 'return_sources',case when cane_private.has_role(p_company,array['administrator','accountant']) then coalesce((select jsonb_agg(jsonb_build_object('invoice_id',e.document_id,'product_id',si.product_id,'source_index',x.ordinality,'lot_id',l.id,'code',l.code,'expiry',l.expires_on,'remaining',((x.value->>'quantity')::numeric-coalesce((select sum((a->>'quantity')::numeric) from public.sales_returns rt cross join lateral jsonb_array_elements(rt.lines) rl cross join lateral jsonb_array_elements(rl->'allocations') a where rt.company_id=p_company and rt.invoice_id=e.document_id and rt.reversal_id is null and (a->>'source_index')::integer=x.ordinality),0))::text) order by e.date,e.id,x.ordinality) from public.operation_events e cross join lateral jsonb_array_elements(coalesce(e.detail->'consumed','[]')) with ordinality x join public.stock_items si on si.company_id=e.company_id and si.id=(x.value->>'item_id')::uuid join public.stock_lots l on l.company_id=e.company_id and l.id=(x.value->>'lot_id')::uuid where e.company_id=p_company and e.kind='sale' and e.reversal_id is null),'[]') else '[]'::jsonb end,
 'returns',coalesce((select jsonb_agg((to_jsonb(r)-array['company_id','amount','cost','refund','lines'])||jsonb_build_object('amount',r.amount::text,'refund',r.refund::text,'cost',case when cane_private.has_role(p_company,array['administrator','accountant']) then r.cost::text else null end,'lines',case when cane_private.has_role(p_company,array['administrator','accountant']) then r.lines else (select jsonb_agg(l-'allocations') from jsonb_array_elements(r.lines) l) end) order by r.date desc,r.return_number desc,r.id) from public.sales_returns r where company_id=p_company),'[]'),
 'credits',coalesce((select jsonb_agg((to_jsonb(c)-array['company_id','amount'])||jsonb_build_object('amount',c.amount::text) order by c.date desc,c.id) from public.sales_credit_notes c where company_id=p_company),'[]'),
 'checkouts',coalesce((select jsonb_agg((to_jsonb(c)-array['company_id','tendered','change'])||jsonb_build_object('tendered',c.tendered::text,'change',c.change::text) order by c.date desc,c.id) from public.pos_sales c where company_id=p_company),'[]'),
 'schedules',coalesce((select jsonb_agg(to_jsonb(s)-'company_id' order by s.next_date,s.id) from public.sales_schedules s where company_id=p_company),'[]'),
 'occurrences',coalesce((select jsonb_agg(to_jsonb(o)-'company_id' order by o.date desc,o.schedule_id) from public.sales_schedule_occurrences o where company_id=p_company),'[]'));
end $$;

create or replace function cane_private.count_snapshot(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$declare f boolean;ops jsonb;counts jsonb;begin
 if not cane_private.has_role(p_company,array['administrator','accountant','inventory']) then raise exception 'Inventory count access required';end if;f:=cane_private.has_role(p_company,array['administrator','accountant']);
 if (select count(*) from public.stock_counts where company_id=p_company)>200 then raise exception 'Stock count capacity reached; pagination required';end if;
 ops:=cane_private.operation_snapshot(p_company);
 select coalesce(jsonb_agg((to_jsonb(r)-array['company_id','lines','review_note','correction_note'])||jsonb_build_object('review_note',case when f then r.review_note else null end,'correction_note',case when f then r.correction_note else null end)||jsonb_build_object('lines',case when f then r.lines else (select jsonb_agg(l-array['expected_value','cost','unit_cost']) from jsonb_array_elements(r.lines) l) end) order by r.date desc,r.created_at desc,r.id),'[]') into counts from public.stock_counts r where company_id=p_company;
 return jsonb_build_object('locations',ops->'locations','counts',counts,'lots',ops->'lots','items',ops->'items','accounts',ops->'accounts','actor_id',auth.uid(),'settings',case when f then (select to_jsonb(s)-'company_id' from public.inventory_control_settings s where company_id=p_company) else null end);
end$$;

create function cane_private.location_snapshot(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$declare f boolean;ops jsonb;begin
 if not cane_private.has_role(p_company,array['administrator','accountant','inventory']) then raise exception 'Inventory or finance access required';end if;
 f:=cane_private.has_role(p_company,array['administrator','accountant']);ops:=cane_private.operation_snapshot(p_company);
 return jsonb_build_object('locations',ops->'locations','items',ops->'items','lots',ops->'lots','transfers',coalesce((select jsonb_agg((to_jsonb(e)-array['company_id','amount','detail'])||jsonb_build_object('detail',case when f then e.detail else (e.detail-'consumed'-'inbound')||jsonb_build_object('consumed',(select jsonb_agg(x-'cost') from jsonb_array_elements(e.detail->'consumed') x),'inbound',(select jsonb_agg(x-'cost') from jsonb_array_elements(e.detail->'inbound') x)) end) order by e.date desc,e.created_at desc) from public.operation_events e where company_id=p_company and kind='transfer'),'[]'));
end$$;
create function public.location_snapshot(p_company uuid) returns jsonb language sql stable security invoker set search_path='' as $$select cane_private.location_snapshot(p_company)$$;
revoke all on function cane_private.location_snapshot(uuid),public.location_snapshot(uuid) from public,anon,authenticated;
grant execute on function cane_private.location_snapshot(uuid),public.location_snapshot(uuid) to authenticated;

create or replace function cane_private.company_export(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_result jsonb:='{}';v_table text;v_rows jsonb;v_expr text;v_schema text;v_count bigint;
begin
 if not cane_private.has_role(p_company,array['administrator']) then raise exception 'Administrator required for company export';end if;
 foreach v_table in array array['companies','accounts','fiscal_periods','journals','journal_lines','customers','products','sales_settings','sales_invoices','sales_receipts','sales_credit_notes','pos_sales','sales_schedules','sales_schedule_occurrences','suppliers','stock_items','operation_settings','recipes','stock_locations','operation_events','stock_lots','sales_returns','inventory_control_settings','stock_counts','invoice_automation','company_profiles','bank_reconciliations','receipt_attachments','business_documents','cash_flow_reviews','staff_directory','setup_imports','acceptance_runs','acceptance_results','acceptance_issues','audit_events','sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests','cash_flow_requests','setup_requests','acceptance_requests','return_requests','count_requests','automation_requests','location_requests'] loop
  v_schema:=case when v_table in ('sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests','cash_flow_requests','setup_requests','acceptance_requests','return_requests','count_requests','automation_requests','location_requests') then 'cane_private' else 'public' end;
  execute format('select count(*) from %I.%I where %I=$1',v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_count using p_company;
  if v_count>50000 then raise exception 'Company export table limit exceeded; use a managed database backup';end if;
  select 'to_jsonb(t)'||coalesce(string_agg(format(' || jsonb_build_object(%L,t.%I::text)',column_name,column_name),''),'') into v_expr from information_schema.columns where table_schema=v_schema and table_name=v_table and data_type='numeric';
  execute format('select coalesce(jsonb_agg(%s),''[]''::jsonb) from %I.%I t where %I=$1',v_expr,v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_rows using p_company;
  v_result:=v_result||jsonb_build_object(v_table,v_rows);
 end loop;
 return jsonb_build_object('format','caneflow-company-v1','company_id',p_company,'schema_version','storage_locations_v9','exported_at',now(),'tables',v_result);
end; $$;

commit;
