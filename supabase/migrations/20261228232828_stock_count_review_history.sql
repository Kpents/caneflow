begin;
alter table public.stock_counts add column corrected_by uuid references auth.users(id),add column corrected_at timestamptz,add column correction_note text;
create index stock_counts_corrector on public.stock_counts(corrected_by);
create or replace function cane_private.protect_stock_count() returns trigger language plpgsql set search_path='' as $$begin
 if tg_op='DELETE' then raise exception 'Stock count history cannot be deleted';end if;
 if old.state in ('cancelled','reversed') or new.version<>old.version+1 or old.id<>new.id or old.company_id<>new.company_id or old.reported_by<>new.reported_by or old.created_at<>new.created_at then raise exception 'Stock count history is immutable';end if;
 if old.state='draft' and new.state in ('draft','submitted','cancelled') then return new;end if;
 if old.state='submitted' and new.state in ('posted','cancelled') and (to_jsonb(old)-array['state','version','reviewed_by','reviewed_at','review_note','event_id','lines'])=(to_jsonb(new)-array['state','version','reviewed_by','reviewed_at','review_note','event_id','lines']) then return new;end if;
 if old.state='posted' and new.state='reversed' and (to_jsonb(old)-array['state','version','corrected_by','corrected_at','correction_note'])=(to_jsonb(new)-array['state','version','corrected_by','corrected_at','correction_note']) then return new;end if;
 raise exception 'Stock count facts are immutable after submission';end$$;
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
   update public.stock_counts set state='reversed',corrected_by=auth.uid(),corrected_at=now(),correction_note=trim(p_command->>'reason'),version=version+1 where company_id=p_company and id=rid;
  end if;
 end if;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'stock_count.'||op,rid,jsonb_build_object('request_key',p_key,'reason',p_command->>'reason','version',p_command->>'version'));
 insert into cane_private.count_requests values(p_company,p_key,p_command,rid);return rid;
end$$;
create or replace function cane_private.count_snapshot(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$declare f boolean;ops jsonb;counts jsonb;begin
 if not cane_private.has_role(p_company,array['administrator','accountant','inventory']) then raise exception 'Inventory count access required';end if;f:=cane_private.has_role(p_company,array['administrator','accountant']);
 if (select count(*) from public.stock_counts where company_id=p_company)>200 then raise exception 'Stock count capacity reached; pagination required';end if;
 ops:=cane_private.operation_snapshot(p_company);
 select coalesce(jsonb_agg((to_jsonb(r)-array['company_id','lines','review_note','correction_note'])||jsonb_build_object('review_note',case when f then r.review_note else null end,'correction_note',case when f then r.correction_note else null end)||jsonb_build_object('lines',case when f then r.lines else (select jsonb_agg(l-array['expected_value','cost','unit_cost']) from jsonb_array_elements(r.lines) l) end) order by r.date desc,r.created_at desc,r.id),'[]') into counts from public.stock_counts r where company_id=p_company;
 return jsonb_build_object('counts',counts,'lots',ops->'lots','items',ops->'items','accounts',ops->'accounts','actor_id',auth.uid(),'settings',case when f then (select to_jsonb(s)-'company_id' from public.inventory_control_settings s where company_id=p_company) else null end);
end$$;
commit;
