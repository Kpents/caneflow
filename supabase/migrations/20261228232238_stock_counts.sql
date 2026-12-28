begin;
create table public.inventory_control_settings(company_id uuid primary key references public.companies(id),variance_account uuid not null,foreign key(company_id,variance_account) references public.accounts(company_id,id));
create index inventory_count_variance_account on public.inventory_control_settings(company_id,variance_account);
create table public.stock_counts(
 id uuid primary key,company_id uuid not null references public.companies(id),reference text not null check(length(trim(reference)) between 1 and 80),date date not null check(isfinite(date)),notes text not null check(length(trim(notes)) between 3 and 500),lines jsonb not null,
 state text not null default 'draft' check(state in ('draft','submitted','posted','cancelled','reversed')),version integer not null default 1,
 reported_by uuid not null references auth.users(id),submitted_by uuid references auth.users(id),reviewed_by uuid references auth.users(id),review_note text,reviewed_at timestamptz,
 event_id uuid,created_at timestamptz not null default now(),unique(company_id,id),unique(company_id,reference),foreign key(company_id,event_id) references public.operation_events(company_id,id)
);
create index stock_counts_reporter on public.stock_counts(reported_by);create index stock_counts_submitter on public.stock_counts(submitted_by);create index stock_counts_reviewer on public.stock_counts(reviewed_by);create index stock_counts_event on public.stock_counts(company_id,event_id);
create table cane_private.count_requests(company_id uuid not null references public.companies(id),key uuid not null,request jsonb not null,result uuid not null,primary key(company_id,key));
alter table public.stock_counts enable row level security;alter table public.inventory_control_settings enable row level security;alter table cane_private.count_requests enable row level security;
revoke all on public.stock_counts,public.inventory_control_settings,cane_private.count_requests from public,anon,authenticated;
create function cane_private.protect_stock_count() returns trigger language plpgsql set search_path='' as $$begin
 if tg_op='DELETE' then raise exception 'Stock count history cannot be deleted';end if;
 if old.state in ('cancelled','reversed') or new.version<>old.version+1 or old.id<>new.id or old.company_id<>new.company_id or old.reported_by<>new.reported_by or old.created_at<>new.created_at then raise exception 'Stock count history is immutable';end if;
 if old.state='draft' and new.state in ('draft','submitted','cancelled') then return new;end if;
 if old.state='submitted' and new.state in ('posted','cancelled') and (to_jsonb(old)-array['state','version','reviewed_by','reviewed_at','review_note','event_id','lines'])=(to_jsonb(new)-array['state','version','reviewed_by','reviewed_at','review_note','event_id','lines']) then return new;end if;
 if old.state='posted' and new.state='reversed' and (to_jsonb(old)-array['state','version','reviewed_by','reviewed_at','review_note'])=(to_jsonb(new)-array['state','version','reviewed_by','reviewed_at','review_note']) then return new;end if;
 raise exception 'Stock count facts are immutable after submission';end$$;
create trigger stock_counts_history before update or delete on public.stock_counts for each row execute function cane_private.protect_stock_count();
create function cane_private.count_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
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
    v_lines:=v_lines||jsonb_build_array(jsonb_build_object('lot_id',lot.id,'item_id',lot.item_id,'code',lot.code,'expiry',lot.expires_on,'expected_remaining',lot.remaining::text,'expected_value',lot.remaining_value::text,'counted',counted::text));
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
     for line in select value from jsonb_array_elements(inbound) loop insert into public.stock_lots(company_id,item_id,event_id,code,received_on,expires_on,quantity,remaining,value,remaining_value) values(p_company,(line->>'item_id')::uuid,eid,line->>'lot',rec.date,(line->>'expiry')::date,(line->>'quantity')::numeric,(line->>'quantity')::numeric,(line->>'cost')::numeric,(line->>'cost')::numeric);end loop;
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
   update public.stock_counts set state='reversed',reviewed_by=auth.uid(),reviewed_at=now(),review_note=trim(p_command->>'reason'),version=version+1 where company_id=p_company and id=rid;
  end if;
 end if;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'stock_count.'||op,rid,jsonb_build_object('request_key',p_key,'reason',p_command->>'reason','version',p_command->>'version'));
 insert into cane_private.count_requests values(p_company,p_key,p_command,rid);return rid;
end$$;
create function cane_private.count_snapshot(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$declare f boolean;ops jsonb;counts jsonb;begin
 if not cane_private.has_role(p_company,array['administrator','accountant','inventory']) then raise exception 'Inventory count access required';end if;f:=cane_private.has_role(p_company,array['administrator','accountant']);
 if (select count(*) from public.stock_counts where company_id=p_company)>200 then raise exception 'Stock count capacity reached; pagination required';end if;
 ops:=cane_private.operation_snapshot(p_company);
 select coalesce(jsonb_agg((to_jsonb(r)-array['company_id','lines'])||jsonb_build_object('lines',case when f then r.lines else (select jsonb_agg(l-array['expected_value','cost','unit_cost']) from jsonb_array_elements(r.lines) l) end) order by r.date desc,r.created_at desc,r.id),'[]') into counts from public.stock_counts r where company_id=p_company;
 return jsonb_build_object('counts',counts,'lots',ops->'lots','items',ops->'items','accounts',ops->'accounts','actor_id',auth.uid(),'settings',case when f then (select to_jsonb(s)-'company_id' from public.inventory_control_settings s where company_id=p_company) else null end);
end$$;
create function public.count_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language sql security invoker set search_path='' as $$select cane_private.count_command(p_company,p_key,p_command)$$;
create function public.count_snapshot(p_company uuid) returns jsonb language sql stable security invoker set search_path='' as $$select cane_private.count_snapshot(p_company)$$;
revoke all on function cane_private.count_command(uuid,uuid,jsonb),public.count_command(uuid,uuid,jsonb),cane_private.count_snapshot(uuid),public.count_snapshot(uuid),cane_private.protect_stock_count() from public,anon,authenticated;
grant execute on function cane_private.count_command(uuid,uuid,jsonb),public.count_command(uuid,uuid,jsonb),cane_private.count_snapshot(uuid),public.count_snapshot(uuid) to authenticated;

alter table public.operation_events drop constraint operation_events_kind_check;
alter table public.operation_events add constraint operation_events_kind_check check(kind in ('purchase','expense','payment','opening','waste','production','sale','cost_allocation','sales_return','stock_count'));
create or replace function cane_private.stock_date(p_company uuid,p_date date) returns void language plpgsql set search_path='' as $$ begin
 if p_date is null or not isfinite(p_date) or p_date>current_date then raise exception 'Use an actual stock date, not a future date';end if;
 if exists(select 1 from public.operation_events e left join public.journals r on r.id=e.reversal_id and r.company_id=e.company_id where e.company_id=p_company and e.kind in ('purchase','opening','waste','production','sale','cost_allocation','sales_return','stock_count') and (e.date>p_date or r.posting_date>p_date)) then raise exception 'Stock entries must follow the latest stock movement date';end if;
end $$;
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
   if exists(select 1 from public.operation_events where company_id=p_company and id=(p_command->>'event_id')::uuid and kind in ('sales_return','stock_count')) then raise exception 'Use the linked return or stock count correction workflow';end if;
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
   insert into public.operation_events(id,company_id,kind,reference,date,due_date,supplier_id,document_id,amount,detail,journal_id) values(v_id,p_company,op,trim(p_command->>'reference'),v_date,v_due,v_supplier,v_doc,v_total,v_detail,v_journal);
   for v_input in select value from jsonb_array_elements(coalesce(v_detail->'inbound','[]')) loop
    insert into public.stock_lots(company_id,item_id,event_id,code,received_on,expires_on,quantity,remaining,value,remaining_value) values(p_company,(v_input->>'item_id')::uuid,v_id,v_input->>'lot',v_date,nullif(v_input->>'expiry','')::date,(v_input->>'quantity')::numeric,(v_input->>'quantity')::numeric,(v_input->>'cost')::numeric,(v_input->>'cost')::numeric);
   end loop;
  end if;
 end if;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'operations.'||op,v_id,jsonb_build_object('request_key',p_key));
 insert into cane_private.operation_requests values(p_company,p_key,p_command,v_id);return v_id;
end $$;
create or replace function cane_private.company_export(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_result jsonb:='{}';v_table text;v_rows jsonb;v_expr text;v_schema text;v_count bigint;
begin
 if not cane_private.has_role(p_company,array['administrator']) then raise exception 'Administrator required for company export';end if;
 foreach v_table in array array['companies','accounts','fiscal_periods','journals','journal_lines','customers','products','sales_settings','sales_invoices','sales_receipts','sales_credit_notes','pos_sales','sales_schedules','sales_schedule_occurrences','suppliers','stock_items','operation_settings','recipes','operation_events','stock_lots','sales_returns','inventory_control_settings','stock_counts','company_profiles','bank_reconciliations','receipt_attachments','business_documents','cash_flow_reviews','staff_directory','setup_imports','acceptance_runs','acceptance_results','acceptance_issues','audit_events','sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests','cash_flow_requests','setup_requests','acceptance_requests','return_requests','count_requests'] loop
  v_schema:=case when v_table in ('sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests','cash_flow_requests','setup_requests','acceptance_requests','return_requests','count_requests') then 'cane_private' else 'public' end;
  execute format('select count(*) from %I.%I where %I=$1',v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_count using p_company;
  if v_count>50000 then raise exception 'Company export table limit exceeded; use a managed database backup';end if;
  select 'to_jsonb(t)'||coalesce(string_agg(format(' || jsonb_build_object(%L,t.%I::text)',column_name,column_name),''),'') into v_expr from information_schema.columns where table_schema=v_schema and table_name=v_table and data_type='numeric';
  execute format('select coalesce(jsonb_agg(%s),''[]''::jsonb) from %I.%I t where %I=$1',v_expr,v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_rows using p_company;
  v_result:=v_result||jsonb_build_object(v_table,v_rows);
 end loop;
 return jsonb_build_object('format','caneflow-company-v1','company_id',p_company,'schema_version','stock_counts_v7','exported_at',now(),'tables',v_result);
end; $$;
commit;
