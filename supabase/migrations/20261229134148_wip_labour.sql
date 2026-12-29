begin;
create table public.wip_settings(company_id uuid primary key references public.companies(id),wip_account uuid not null,version integer not null default 1,foreign key(company_id,wip_account) references public.accounts(company_id,id));
create index wip_settings_account on public.wip_settings(company_id,wip_account);
create index wip_alloc_job on public.operation_events(company_id,(detail->>'wip_id')) where kind='cost_allocation';
create index wip_alloc_pool on public.operation_events(company_id,(detail->>'pool_id')) where kind='cost_allocation';
create table public.manufacturing_jobs(id uuid primary key,company_id uuid not null references public.companies(id),reference text not null check(length(trim(reference)) between 1 and 80),date date not null,recipe_snapshot jsonb not null,inputs jsonb not null,planned_quantity integer not null check(planned_quantity between 1 and 999999),output_item uuid not null,location_id uuid,issue_event_id uuid not null,completion_event_id uuid,state text not null default 'open' check(state in ('open','completed','cancelled','scrapped')),version integer not null default 1,created_by uuid not null references auth.users(id),unique(company_id,id),unique(company_id,reference),foreign key(company_id,output_item) references public.stock_items(company_id,id),foreign key(company_id,location_id) references public.stock_locations(company_id,id),foreign key(company_id,issue_event_id) references public.operation_events(company_id,id),foreign key(company_id,completion_event_id) references public.operation_events(company_id,id));
alter table public.manufacturing_jobs add constraint wip_job_completed_link check((state in ('completed','scrapped'))=(completion_event_id is not null)),add check(version>0),add check(isfinite(date));
create index wip_job_output on public.manufacturing_jobs(company_id,output_item);create index wip_job_location on public.manufacturing_jobs(company_id,location_id);create index wip_job_issue on public.manufacturing_jobs(company_id,issue_event_id);create index wip_job_finish on public.manufacturing_jobs(company_id,completion_event_id);create index wip_job_actor on public.manufacturing_jobs(created_by);
create table public.labour_cost_pools(id uuid primary key,company_id uuid not null references public.companies(id),expense_id uuid not null,category text not null check(category in ('labour','overhead')),total_minutes integer not null check(total_minutes between 1 and 10000000),total_cost numeric(20,4) not null check(total_cost>0),reason text not null check(length(trim(reason)) between 3 and 400),created_by uuid not null references auth.users(id),unique(company_id,id),unique(company_id,expense_id),foreign key(company_id,expense_id) references public.operation_events(company_id,id));
create index labour_pool_actor on public.labour_cost_pools(created_by);
create table cane_private.wip_requests(company_id uuid not null references public.companies(id),key uuid not null,request jsonb not null,result uuid not null,primary key(company_id,key));
alter table public.wip_settings enable row level security;alter table public.manufacturing_jobs enable row level security;alter table public.labour_cost_pools enable row level security;alter table cane_private.wip_requests enable row level security;
revoke all on public.wip_settings,public.manufacturing_jobs,public.labour_cost_pools,cane_private.wip_requests from public,anon,authenticated;
alter table public.operation_events drop constraint operation_events_kind_check;
alter table public.operation_events add constraint operation_events_kind_check check(kind in ('purchase','expense','payment','opening','waste','production','sale','cost_allocation','sales_return','stock_count','transfer','wip_issue','wip_writeoff'));
create function cane_private.protect_wip() returns trigger language plpgsql set search_path='' as $$begin
 if tg_op='DELETE' or tg_table_name='labour_cost_pools' then raise exception 'WIP source history is immutable';end if;
 if (to_jsonb(new)-array['state','version','completion_event_id'])<>(to_jsonb(old)-array['state','version','completion_event_id']) or new.version<>old.version+1 or old.state='cancelled' or not((old.state='open' and new.state in ('open','completed','cancelled','scrapped')) or(old.state in ('completed','scrapped') and new.state='open')) or ((new.state in ('completed','scrapped'))<>(new.completion_event_id is not null)) then raise exception 'WIP history requires a linked controlled transition';end if;return new;
end$$;
create trigger wip_job_history before update or delete on public.manufacturing_jobs for each row execute function cane_private.protect_wip();
create trigger labour_pool_history before update or delete on public.labour_cost_pools for each row execute function cane_private.protect_wip();
revoke all on function cane_private.protect_wip() from public,anon,authenticated;
create function cane_private.wip_control(c uuid) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('expected',expected::text,'ledger',ledger::text,'difference',(ledger-expected)::text) from
 (select coalesce(sum(e.amount+coalesce((select sum(a.amount) from public.operation_events a where a.company_id=c and a.kind='cost_allocation' and a.reversal_id is null and a.detail->>'wip_id'=j.id::text),0)),0)::numeric(20,4) expected from public.manufacturing_jobs j join public.operation_events e on e.company_id=c and e.id=j.issue_event_id where j.company_id=c and j.state='open') a cross join
 (select coalesce(sum(l.debit-l.credit),0)::numeric(20,4) ledger from public.journal_lines l join public.wip_settings s on s.company_id=c and s.wip_account=l.account_id join public.journals j on j.company_id=c and j.id=l.journal_id and j.state='posted' where l.company_id=c) b
$$;
revoke all on function cane_private.wip_control(uuid) from public,anon,authenticated;
create function cane_private.wip_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare op text:=p_command->>'action';rid uuid:=(p_command->>'id')::uuid;d date:=(p_command->>'date')::date;req cane_private.wip_requests;s public.operation_settings;w public.wip_settings;job public.manufacturing_jobs;r public.recipes;item public.stock_items;pool public.labour_cost_pools;e public.operation_events;source public.operation_events;lot public.stock_lots;x jsonb;consumed jsonb:='[]';inputs jsonb:='[]';lines jsonb:='[]';moves jsonb;qty numeric;cost numeric;total numeric:=0;used_minutes integer;mins integer;allocated numeric;event uuid:=gen_random_uuid();journal uuid;account uuid;seen uuid[]:='{}';idx integer;result uuid:=rid;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant','production']) then raise exception 'Production or finance access required';end if;
 if op not in ('start','finish') and not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Finance access required for WIP costing and corrections';end if;
 if op='configure' and not cane_private.has_role(p_company,array['administrator']) then raise exception 'Administrator required for WIP mapping';end if;
 if p_key is null or rid is null or op is null or octet_length(p_command::text)>30000 or exists(select 1 from jsonb_object_keys(p_command) k where k not in ('action','id','version','date','reference','recipe_id','recipe_version','planned_quantity','inputs','location_id','reason','confirmed','output_quantity','lot','expiry','expense_id','total_minutes','pool_id','minutes','allocation_id','wip_account','category')) then raise exception 'Invalid WIP command';end if;
 perform 1 from public.companies where id=p_company and environment='development' for update;if not found then raise exception 'WIP posting is development-only until production approval';end if;
 select * into req from cane_private.wip_requests where company_id=p_company and key=p_key;if found then if req.request<>p_command then raise exception 'WIP retry key conflicts';end if;return req.result;end if;
 if p_command->>'confirmed' is distinct from 'true' or length(trim(coalesce(p_command->>'reason',''))) not between 3 and 400 then raise exception 'Confirm the actual reviewed WIP facts and reason';end if;
 if op in ('start','pool','allocate') and (select count(*) from cane_private.wip_requests where company_id=p_company)>=8000 then raise exception 'WIP request capacity reached';end if;
 select * into s from public.operation_settings where company_id=p_company;select * into w from public.wip_settings where company_id=p_company;
 if op='configure' then
  if rid<>p_company or coalesce(w.version,0) is distinct from (p_command->>'version')::integer then raise exception 'WIP settings changed; reload';end if;
  if exists(select 1 from public.manufacturing_jobs where company_id=p_company) then raise exception 'WIP mapping freezes after the first job';end if;
  account:=(p_command->>'wip_account')::uuid;
  if s.company_id is null or not exists(select 1 from public.accounts where company_id=p_company and id=account and active and kind='Asset') or account in(s.raw,s.packaging,s.finished) or exists(select 1 from public.sales_settings where company_id=p_company and account in(receivable,cash,bank,mobile_money)) then raise exception 'Choose a distinct active WIP asset account after operational setup';end if;
  if coalesce((select sum(debit-credit) from public.journal_lines where company_id=p_company and account_id=account),0)<>0 then raise exception 'WIP mapping requires a reviewed zero starting ledger balance';end if;
  insert into public.wip_settings values(p_company,account,1) on conflict(company_id) do update set wip_account=excluded.wip_account,version=wip_settings.version+1;
 elsif op='pool' then
  select * into source from public.operation_events where company_id=p_company and id=(p_command->>'expense_id')::uuid and kind='expense' and reversal_id is null;
  if not found then raise exception 'Choose an unreversed recorded expense';end if;
  if coalesce(p_command->>'total_minutes','') !~ '^[1-9][0-9]{0,7}$' or (p_command->>'total_minutes')::integer>10000000 or coalesce(p_command->>'category','') not in ('labour','overhead') then raise exception 'Review category and positive total allocation minutes';end if;
  total:=source.amount-coalesce((select sum(amount) from public.operation_events where company_id=p_company and kind='cost_allocation' and reversal_id is null and detail->>'expense_id'=source.id::text),0);
  if total<=0 then raise exception 'Source expense is fully allocated';end if;
  if (select count(*) from public.labour_cost_pools where company_id=p_company)>=1000 then raise exception 'Cost pool capacity reached';end if;
  insert into public.labour_cost_pools values(rid,p_company,source.id,p_command->>'category',(p_command->>'total_minutes')::integer,total,trim(p_command->>'reason'),auth.uid());
 else
  if w.company_id is null or s.company_id is null then raise exception 'Administrator must configure dedicated WIP and operational accounts';end if;
  if (cane_private.wip_control(p_company)->>'difference')::numeric<>0 then raise exception 'WIP ledger differs from open jobs; finance must reconcile before posting';end if;
  perform cane_private.stock_date(p_company,d);
  select * into job from public.manufacturing_jobs where company_id=p_company and id=rid;
  if coalesce(job.version,0) is distinct from (p_command->>'version')::integer then raise exception 'WIP job changed; reload';end if;
  if op in ('start','allocate','finish','scrap') and (select count(*) from public.operation_events where company_id=p_company)>=2000 then raise exception 'Operational capacity reached';end if;
  if op='start' then
   if job.id is not null then raise exception 'WIP job already exists';end if;
   if (select count(*) from public.manufacturing_jobs where company_id=p_company)>=1000 then raise exception 'WIP job capacity reached';end if;
   select * into r from public.recipes where company_id=p_company and id=(p_command->>'recipe_id')::uuid and active;if not found or r.version is distinct from (p_command->>'recipe_version')::integer then raise exception 'Recipe changed or inactive';end if;
   if not exists(select 1 from public.stock_items where company_id=p_company and id=r.output_item and active) then raise exception 'Finished output item is inactive';end if;
   if coalesce(p_command->>'planned_quantity','') !~ '^[1-9][0-9]{0,5}$' then raise exception 'Plan whole positive bottles';end if;
   perform cane_private.checked_location(p_company,nullif(p_command->>'location_id','')::uuid);
   if jsonb_typeof(p_command->'inputs') is distinct from 'array' or jsonb_array_length(p_command->'inputs')<>jsonb_array_length(r.inputs) then raise exception 'Supply each actual recipe input once';end if;
   for x in select value from jsonb_array_elements(p_command->'inputs') loop
    select * into item from public.stock_items where company_id=p_company and id=(x->>'item_id')::uuid and active and kind in ('raw','packaging');
    if not found or item.id=any(seen) or not exists(select 1 from jsonb_array_elements(r.inputs) z where z->>'item_id'=item.id::text) then raise exception 'Supply each actual recipe input once';end if;seen:=array_append(seen,item.id);
    if jsonb_typeof(x->'quantity') is distinct from 'string' or coalesce(x->>'quantity','') !~ '^(0|[1-9][0-9]{0,9})(\.[0-9]{1,4})?$' then raise exception 'Actual inputs require exact decimal quantities';end if;qty:=(x->>'quantity')::numeric;
    if qty<=0 or (item.unit='piece' and qty<>trunc(qty)) then raise exception 'Use positive actual inputs; pieces must be whole';end if;
    moves:=cane_private.consume_stock(p_company,item.id,qty,d,false,nullif(p_command->>'location_id','')::uuid);consumed:=consumed||moves;inputs:=inputs||jsonb_build_array(jsonb_build_object('item_id',item.id,'quantity',qty::text));select sum((m->>'cost')::numeric) into cost from jsonb_array_elements(moves) m;total:=total+cost;
    if cost>0 then lines:=lines||jsonb_build_array(jsonb_build_object('account_id',case item.kind when 'raw' then s.raw else s.packaging end,'debit','0','credit',cost::text));end if;
   end loop;
   if total<=0 then raise exception 'Issued materials must have positive recorded value';end if;
   lines:=lines||jsonb_build_array(jsonb_build_object('account_id',w.wip_account,'debit',total::text,'credit','0'));
   journal:=cane_private.post_internal(p_company,p_key,d,'DEV-WIP-MAT-'||rid::text,'Issue actual materials to WIP',lines,null);
   insert into public.operation_events(id,company_id,kind,reference,date,amount,detail,journal_id) values(event,p_company,'wip_issue','WIP-MAT-'||rid::text,d,total,jsonb_build_object('consumed',consumed,'wip_id',rid,'notes',p_command->>'reason','location_id',nullif(p_command->>'location_id','')::uuid),journal);
   insert into public.manufacturing_jobs(id,company_id,reference,date,recipe_snapshot,inputs,planned_quantity,output_item,location_id,issue_event_id,created_by) values(rid,p_company,trim(p_command->>'reference'),d,to_jsonb(r)-'company_id',inputs,(p_command->>'planned_quantity')::integer,r.output_item,nullif(p_command->>'location_id','')::uuid,event,auth.uid());
  elsif op='allocate' then
   if job.id is null or job.state<>'open' then raise exception 'Choose an open WIP job';end if;
   select * into pool from public.labour_cost_pools where company_id=p_company and id=(p_command->>'pool_id')::uuid;if not found then raise exception 'Choose a reviewed company cost pool';end if;
   select * into source from public.operation_events where company_id=p_company and id=pool.expense_id and reversal_id is null;if not found or d<source.date then raise exception 'Source expense is reversed or later than allocation';end if;
   if coalesce(p_command->>'minutes','') !~ '^[1-9][0-9]{0,7}$' then raise exception 'Enter positive actual reviewed allocation minutes';end if;mins:=(p_command->>'minutes')::integer;
   select coalesce(sum((detail->>'minutes')::integer),0),coalesce(sum(amount),0) into used_minutes,allocated from public.operation_events where company_id=p_company and kind='cost_allocation' and detail->>'pool_id'=pool.id::text and reversal_id is null;
   if mins>pool.total_minutes-used_minutes then raise exception 'Allocation exceeds remaining reviewed minutes';end if;
   total:=round(pool.total_cost*(used_minutes+mins)/pool.total_minutes,4)-allocated;if total<=0 then raise exception 'Allocation rounds to zero; review a larger actual allocation';end if;
   select coalesce(max((detail->>'allocation_index')::integer),0)+1 into idx from public.operation_events where company_id=p_company and kind='cost_allocation' and detail->>'pool_id'=pool.id::text;
   journal:=cane_private.post_internal(p_company,p_key,d,'DEV-WIP-COST-'||event::text,'Allocate recorded expense by reviewed minutes',jsonb_build_array(jsonb_build_object('account_id',w.wip_account,'debit',total::text,'credit','0'),jsonb_build_object('account_id',source.detail->>'expense_account','debit','0','credit',total::text)),null);
   insert into public.operation_events(id,company_id,kind,reference,date,document_id,amount,detail,journal_id) values(event,p_company,'cost_allocation','WIP-COST-'||event::text,d,job.issue_event_id,total,jsonb_build_object('wip_id',rid,'pool_id',pool.id,'expense_id',source.id,'category',pool.category,'minutes',mins,'allocation_index',idx,'notes',p_command->>'reason'),journal);update public.manufacturing_jobs set version=version+1 where company_id=p_company and id=rid;result:=event;
  elsif op='finish' then
   if job.id is null or job.state<>'open' then raise exception 'Choose an open WIP job';end if;
   if coalesce(p_command->>'output_quantity','') !~ '^[1-9][0-9]{0,5}$' then raise exception 'Record actual whole positive output bottles';end if;
   if (select count(*) from public.stock_lots where company_id=p_company)>=3000 then raise exception 'Stock lot capacity reached';end if;
   if not exists(select 1 from public.stock_items where company_id=p_company and id=job.output_item and active) then raise exception 'Finished output item is inactive';end if;
   perform cane_private.checked_location(p_company,job.location_id);select * into source from public.operation_events where company_id=p_company and id=job.issue_event_id;total:=source.amount+coalesce((select sum(amount) from public.operation_events where company_id=p_company and kind='cost_allocation' and reversal_id is null and detail->>'wip_id'=rid::text),0);
   journal:=cane_private.post_internal(p_company,p_key,d,'DEV-WIP-FIN-'||event::text,'Complete WIP into finished inventory',jsonb_build_array(jsonb_build_object('account_id',s.finished,'debit',total::text,'credit','0'),jsonb_build_object('account_id',w.wip_account,'debit','0','credit',total::text)),null);
   insert into public.operation_events(id,company_id,kind,reference,date,amount,detail,journal_id) values(event,p_company,'production',trim(p_command->>'reference'),d,total,jsonb_build_object('wip_id',rid,'wip_trace_only',true,'consumed',source.detail->'consumed','recipe',job.recipe_snapshot,'actual_inputs',job.inputs,'notes',p_command->>'reason','location_id',job.location_id,'inbound',jsonb_build_array(jsonb_build_object('item_id',job.output_item,'quantity',p_command->>'output_quantity','cost',total::text,'lot',trim(p_command->>'lot'),'expiry',p_command->>'expiry'))),journal);
   if nullif(p_command->>'expiry','') is null then raise exception 'Actual finished expiry is required';end if;
   insert into public.stock_lots(company_id,item_id,event_id,code,received_on,expires_on,quantity,remaining,value,remaining_value,location_id) values(p_company,job.output_item,event,trim(p_command->>'lot'),d,(p_command->>'expiry')::date,(p_command->>'output_quantity')::integer,(p_command->>'output_quantity')::integer,total,total,job.location_id);
   update public.manufacturing_jobs set state='completed',completion_event_id=event,version=version+1 where company_id=p_company and id=rid;
  elsif op='scrap' then
   if job.id is null or job.state<>'open' then raise exception 'Choose an open WIP job for full write-off';end if;
   select * into source from public.operation_events where company_id=p_company and id=job.issue_event_id;total:=source.amount+coalesce((select sum(amount) from public.operation_events where company_id=p_company and kind='cost_allocation' and reversal_id is null and detail->>'wip_id'=rid::text),0);
   journal:=cane_private.post_internal(p_company,p_key,d,'DEV-WIP-SCRAP-'||event::text,'Write off actual failed WIP',jsonb_build_array(jsonb_build_object('account_id',s.waste,'debit',total::text,'credit','0'),jsonb_build_object('account_id',w.wip_account,'debit','0','credit',total::text)),null);
   insert into public.operation_events(id,company_id,kind,reference,date,amount,detail,journal_id) values(event,p_company,'wip_writeoff','WIP-SCRAP-'||event::text,d,total,jsonb_build_object('wip_id',rid,'notes',p_command->>'reason'),journal);
   update public.manufacturing_jobs set state='scrapped',completion_event_id=event,version=version+1 where company_id=p_company and id=rid;
  elsif op='reverse_allocation' then
   if job.id is null or job.state<>'open' then raise exception 'Reopen the unused completed output before correcting WIP costs';end if;
   select * into e from public.operation_events where company_id=p_company and id=(p_command->>'allocation_id')::uuid and kind='cost_allocation' and reversal_id is null and detail->>'wip_id'=rid::text;
   if not found or d<e.date then raise exception 'Choose an active WIP allocation and a later correction date';end if;
   if exists(select 1 from public.operation_events where company_id=p_company and kind='cost_allocation' and reversal_id is null and detail->>'pool_id'=e.detail->>'pool_id' and (detail->>'allocation_index')::integer>(e.detail->>'allocation_index')::integer) then raise exception 'Correct the latest active allocation in this cost pool first';end if;
   journal:=cane_private.operation_reverse(p_company,e.journal_id,d,p_command->>'reason');update public.operation_events set reversal_id=journal where company_id=p_company and id=e.id;update public.manufacturing_jobs set version=version+1 where company_id=p_company and id=rid;result:=e.id;
  elsif op='reopen' then
   if job.id is null or job.state not in ('completed','scrapped') then raise exception 'Choose a completed or scrapped WIP job';end if;
   select * into e from public.operation_events where company_id=p_company and id=job.completion_event_id;
   if d<e.date or exists(select 1 from public.operation_events where company_id=p_company and kind='cost_allocation' and reversal_id is null and document_id=e.id) then raise exception 'Correct later finished-lot allocations before reopening';end if;
   if job.state='completed' then select * into lot from public.stock_lots where company_id=p_company and event_id=e.id;end if;
   if job.state='completed' and (lot.id is null or lot.remaining<>lot.quantity or lot.remaining_value<>lot.value) then raise exception 'Finished output has downstream use; reverse downstream movements first';end if;
   journal:=cane_private.operation_reverse(p_company,e.journal_id,d,p_command->>'reason');update public.stock_lots set remaining=0,remaining_value=0 where company_id=p_company and id=lot.id;update public.operation_events set reversal_id=journal where company_id=p_company and id=e.id;update public.manufacturing_jobs set state='open',completion_event_id=null,version=version+1 where company_id=p_company and id=rid;
  elsif op='cancel' then
   if job.id is null or job.state<>'open' then raise exception 'Choose an open WIP job';end if;
   if exists(select 1 from public.operation_events where company_id=p_company and kind='cost_allocation' and reversal_id is null and detail->>'wip_id'=rid::text) then raise exception 'Correct all WIP allocations before cancelling materials';end if;
   select * into source from public.operation_events where company_id=p_company and id=job.issue_event_id;
   for x in select value from jsonb_array_elements(source.detail->'consumed') loop update public.stock_lots set remaining=remaining+(x->>'quantity')::numeric,remaining_value=remaining_value+(x->>'cost')::numeric where company_id=p_company and id=(x->>'lot_id')::uuid;end loop;
   journal:=cane_private.operation_reverse(p_company,source.journal_id,d,p_command->>'reason');update public.operation_events set reversal_id=journal where company_id=p_company and id=source.id;update public.manufacturing_jobs set state='cancelled',version=version+1 where company_id=p_company and id=rid;
  else raise exception 'Unknown WIP action';end if;
  if (cane_private.wip_control(p_company)->>'difference')::numeric<>0 then raise exception 'WIP ledger reconciliation failed; transaction rolled back';end if;
 end if;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'wip.'||op,result,jsonb_build_object('request_key',p_key,'job_id',rid,'reason',p_command->>'reason'));
 insert into cane_private.wip_requests values(p_company,p_key,p_command,result);return result;
end$$;
create function public.wip_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language sql security invoker set search_path='' as $$select cane_private.wip_command(p_company,p_key,p_command)$$;
revoke all on function cane_private.wip_command(uuid,uuid,jsonb),public.wip_command(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function cane_private.wip_command(uuid,uuid,jsonb),public.wip_command(uuid,uuid,jsonb) to authenticated;

create function cane_private.wip_snapshot(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$declare f boolean;begin
 if not cane_private.has_role(p_company,array['administrator','accountant','production']) then raise exception 'Production or finance access required';end if;f:=cane_private.has_role(p_company,array['administrator','accountant']);
 if (select count(*) from public.manufacturing_jobs where company_id=p_company)>1000 or (select count(*) from public.labour_cost_pools where company_id=p_company)>1000 then raise exception 'WIP snapshot capacity reached';end if;
 return jsonb_build_object('operations',cane_private.operation_snapshot(p_company),'settings',case when f then (select to_jsonb(w)-'company_id' from public.wip_settings w where company_id=p_company) else null end,'configured',exists(select 1 from public.wip_settings where company_id=p_company),'control',case when f then cane_private.wip_control(p_company) else null end,
 'jobs',coalesce((select jsonb_agg((to_jsonb(j)-'company_id')||jsonb_build_object('notes',e.detail->>'notes','cost',case when f then (case when j.state='cancelled' then 0 else e.amount+coalesce((select sum(amount) from public.operation_events where company_id=p_company and kind='cost_allocation' and reversal_id is null and detail->>'wip_id'=j.id::text),0) end)::numeric(20,4)::text else null end) order by j.date desc,j.id) from public.manufacturing_jobs j join public.operation_events e on e.company_id=p_company and e.id=j.issue_event_id where j.company_id=p_company),'[]'),
 'pools',case when f then coalesce((select jsonb_agg((to_jsonb(p)-array['company_id','total_cost'])||jsonb_build_object('total_cost',p.total_cost::text,'expense_reference',e.reference,'used_minutes',coalesce((select sum((detail->>'minutes')::integer) from public.operation_events where company_id=p_company and kind='cost_allocation' and reversal_id is null and detail->>'pool_id'=p.id::text),0),'allocated',coalesce((select sum(amount) from public.operation_events where company_id=p_company and kind='cost_allocation' and reversal_id is null and detail->>'pool_id'=p.id::text),0)::numeric(20,4)::text) order by p.id) from public.labour_cost_pools p join public.operation_events e on e.company_id=p_company and e.id=p.expense_id where p.company_id=p_company),'[]') else '[]'::jsonb end,
 'allocations',case when f then coalesce((select jsonb_agg(jsonb_build_object('id',id,'job_id',detail->>'wip_id','pool_id',detail->>'pool_id','date',date,'minutes',detail->>'minutes','amount',amount::text,'reversal_id',reversal_id,'notes',detail->>'notes') order by created_at,id) from public.operation_events where company_id=p_company and kind='cost_allocation' and detail?'wip_id'),'[]') else '[]'::jsonb end);
end$$;
create function public.wip_snapshot(p_company uuid) returns jsonb language sql stable security invoker set search_path='' as $$select cane_private.wip_snapshot(p_company)$$;
revoke all on function cane_private.wip_snapshot(uuid),public.wip_snapshot(uuid) from public,anon,authenticated;
grant execute on function cane_private.wip_snapshot(uuid),public.wip_snapshot(uuid) to authenticated;

create or replace function cane_private.stock_date(p_company uuid,p_date date) returns void language plpgsql set search_path='' as $$begin
 if p_date is null or not isfinite(p_date) or p_date>current_date then raise exception 'Use an actual stock date, not a future date';end if;
 if exists(select 1 from public.operation_events e left join public.journals r on r.id=e.reversal_id and r.company_id=e.company_id where e.company_id=p_company and e.kind in ('purchase','opening','waste','production','sale','cost_allocation','sales_return','stock_count','transfer','wip_issue') and (e.date>p_date or r.posting_date>p_date or e.transfer_reversed_on>p_date)) then raise exception 'Stock entries must follow the latest stock movement date';end if;
end$$;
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
   if exists(select 1 from public.labour_cost_pools where company_id=p_company and expense_id=(p_command->>'expense_id')::uuid) then raise exception 'Use the reviewed WIP cost pool for this reserved expense';end if;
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
   if exists(select 1 from public.operation_events where company_id=p_company and id=(p_command->>'event_id')::uuid and (kind='wip_issue' or detail?'wip_id')) then raise exception 'Use linked WIP completion or allocation correction';end if;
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
create or replace function cane_private.location_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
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
  if p_command->>'active'='false' and (exists(select 1 from public.stock_lots where company_id=p_company and location_id=rid and remaining>0) or exists(select 1 from public.manufacturing_jobs where company_id=p_company and location_id=rid and state='open')) then raise exception 'Move remaining stock before deactivating its location';end if;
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
create or replace function cane_private.company_export(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_result jsonb:='{}';v_table text;v_rows jsonb;v_expr text;v_schema text;v_count bigint;
begin
 if not cane_private.has_role(p_company,array['administrator']) then raise exception 'Administrator required for company export';end if;
 foreach v_table in array array['companies','accounts','fiscal_periods','journals','journal_lines','customers','products','sales_settings','sales_invoices','sales_receipts','sales_credit_notes','pos_sales','sales_schedules','sales_schedule_occurrences','suppliers','stock_items','operation_settings','recipes','stock_locations','operation_events','stock_lots','production_measurements','wip_settings','manufacturing_jobs','labour_cost_pools','sales_returns','inventory_control_settings','stock_counts','invoice_automation','company_profiles','bank_reconciliations','receipt_attachments','business_documents','cash_flow_reviews','staff_directory','setup_imports','acceptance_runs','acceptance_results','acceptance_issues','audit_events','sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests','cash_flow_requests','setup_requests','acceptance_requests','return_requests','count_requests','automation_requests','location_requests','measurement_requests','wip_requests'] loop
  v_schema:=case when v_table in ('sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests','cash_flow_requests','setup_requests','acceptance_requests','return_requests','count_requests','automation_requests','location_requests','measurement_requests','wip_requests') then 'cane_private' else 'public' end;
  execute format('select count(*) from %I.%I where %I=$1',v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_count using p_company;
  if v_count>50000 then raise exception 'Company export table limit exceeded; use a managed database backup';end if;
  select 'to_jsonb(t)'||coalesce(string_agg(format(' || jsonb_build_object(%L,t.%I::text)',column_name,column_name),''),'') into v_expr from information_schema.columns where table_schema=v_schema and table_name=v_table and data_type='numeric';
  execute format('select coalesce(jsonb_agg(%s),''[]''::jsonb) from %I.%I t where %I=$1',v_expr,v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_rows using p_company;
  v_result:=v_result||jsonb_build_object(v_table,v_rows);
 end loop;
 return jsonb_build_object('format','caneflow-company-v1','company_id',p_company,'schema_version','wip_labour_v11','exported_at',now(),'tables',v_result);
end; $$;
commit;
