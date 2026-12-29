begin;
create table public.production_measurements(
 id uuid primary key,company_id uuid not null references public.companies(id),batch_id uuid not null,version integer not null check(version>0),previous_id uuid,state text not null check(state in ('recorded','withdrawn')),
 batch_reference text not null,batch_date date not null,cane_inputs jsonb not null check(jsonb_typeof(cane_inputs)='array'),cane_kg numeric(20,4) not null check(cane_kg>0),extracted_litres numeric(20,4) not null check(extracted_litres>0),
 started_at timestamptz not null,ended_at timestamptz not null,duration_seconds integer not null check(duration_seconds between 1 and 86400),reason text not null check(length(trim(reason)) between 3 and 400),recorded_by uuid not null references auth.users(id),recorded_at timestamptz not null default now(),
 unique(company_id,id),unique(company_id,batch_id,version),foreign key(company_id,batch_id) references public.operation_events(company_id,id),foreign key(company_id,previous_id) references public.production_measurements(company_id,id) deferrable initially deferred,
 check(isfinite(started_at) and isfinite(ended_at) and ended_at>started_at and extract(epoch from ended_at-started_at)=duration_seconds),check((started_at at time zone 'UTC')::date=batch_date)
);
create index measurement_previous on public.production_measurements(company_id,previous_id);
create index measurement_actor on public.production_measurements(recorded_by);
create table cane_private.measurement_requests(company_id uuid not null references public.companies(id),key uuid not null,request jsonb not null,result uuid not null,primary key(company_id,key));
alter table public.production_measurements enable row level security;alter table cane_private.measurement_requests enable row level security;
revoke all on public.production_measurements,cane_private.measurement_requests from public,anon,authenticated;
create function cane_private.protect_measurement() returns trigger language plpgsql set search_path='' as $$begin raise exception 'Measurement history is immutable; append a reviewed revision or withdrawal';end$$;
revoke all on function cane_private.protect_measurement() from public,anon,authenticated;
create trigger measurement_history before update or delete on public.production_measurements for each row execute function cane_private.protect_measurement();
create function cane_private.measurement_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare op text:=p_command->>'action';rid uuid:=(p_command->>'id')::uuid;bid uuid:=(p_command->>'batch_id')::uuid;req cane_private.measurement_requests;last public.production_measurements;e public.operation_events;i public.stock_items;x jsonb;cid uuid;seen uuid[]:='{}';inputs jsonb:='[]';kg numeric:=0;q numeric;litres numeric;starts timestamptz;ends timestamptz;seconds integer;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant','production']) then raise exception 'Production or finance access required';end if;
 if p_key is null or rid is null or bid is null or op is null or op not in ('record','withdraw') or octet_length(p_command::text)>6000 then raise exception 'Invalid measurement command';end if;
 if exists(select 1 from jsonb_object_keys(p_command) k where k not in ('action','id','batch_id','version','cane_item_ids','extracted_litres','started_at','ended_at','reason','confirmed')) then raise exception 'Unexpected measurement field';end if;
 perform 1 from public.companies where id=p_company and environment='development' for update;if not found then raise exception 'Measurements are development-only until production approval';end if;
 select * into req from cane_private.measurement_requests where company_id=p_company and key=p_key;if found then if req.request<>p_command then raise exception 'Measurement retry key conflicts';end if;return req.result;end if;
 select * into e from public.operation_events where company_id=p_company and id=bid and kind='production';if not found then raise exception 'Company production batch required';end if;
 select * into last from public.production_measurements where company_id=p_company and batch_id=bid order by version desc limit 1;
 if coalesce(p_command->>'version','') !~ '^[0-9]{1,9}$' or coalesce(last.version,0) is distinct from (p_command->>'version')::integer then raise exception 'Measurement changed; reload before saving';end if;
 if p_command->>'confirmed' is distinct from 'true' or length(trim(coalesce(p_command->>'reason',''))) not between 3 and 400 then raise exception 'Confirm the selected cane, measured juice, actual timing and reason';end if;
 if op='record' then
  if e.reversal_id is not null then raise exception 'Do not measure a reversed batch';end if;
  if (select count(*) from public.production_measurements where company_id=p_company)>=4000 or (select count(*) from cane_private.measurement_requests where company_id=p_company)>=8000 then raise exception 'Measurement history capacity reached';end if;
  if jsonb_typeof(p_command->'cane_item_ids') is distinct from 'array' then raise exception 'Select recorded cane inputs';end if;
  if jsonb_array_length(p_command->'cane_item_ids') not between 1 and 20 then raise exception 'Select 1–20 actual cane inputs';end if;
  for x in select value from jsonb_array_elements(p_command->'cane_item_ids') loop
   if jsonb_typeof(x)<>'string' then raise exception 'Select actual cane input identifiers';end if;cid:=(x#>>'{}')::uuid;if cid=any(seen) then raise exception 'Select each cane input once';end if;seen:=array_append(seen,cid);
   select * into i from public.stock_items where company_id=p_company and id=cid and kind='raw' and unit='kg';if not found then raise exception 'Cane inputs must be recorded raw materials measured in kg';end if;
   select (a->>'quantity')::numeric into q from jsonb_array_elements(coalesce(e.detail->'actual_inputs','[]')) a where a->>'item_id'=cid::text;
   if q is null or q<=0 then raise exception 'Selected cane is absent from actual batch consumption';end if;
   kg:=kg+q;inputs:=inputs||jsonb_build_array(jsonb_build_object('item_id',cid,'sku',i.sku,'name',i.name,'quantity',q::text,'unit','kg'));
  end loop;
  if jsonb_typeof(p_command->'extracted_litres') is distinct from 'string' or coalesce(p_command->>'extracted_litres','') !~ '^(0|[1-9][0-9]{0,7})(\.[0-9]{1,4})?$' then raise exception 'Measured litres must be an exact decimal string';end if;litres:=(p_command->>'extracted_litres')::numeric;if litres<=0 then raise exception 'Measured litres must be positive';end if;
  if coalesce(p_command->>'started_at','') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$' or coalesce(p_command->>'ended_at','') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$' then raise exception 'Use actual UTC run times with whole seconds';end if;
  starts:=(p_command->>'started_at')::timestamptz;ends:=(p_command->>'ended_at')::timestamptz;
  if not isfinite(starts) or not isfinite(ends) or (starts at time zone 'UTC')::date<>e.date or ends<=starts or ends>now() or ends-starts>interval '24 hours' then raise exception 'Run must start on the batch date, finish after its start, within 24 hours and not in the future';end if;
  seconds:=extract(epoch from ends-starts)::integer;
 else
  if last.id is null or last.state<>'recorded' then raise exception 'A recorded measurement is required for withdrawal';end if;
  inputs:=last.cane_inputs;kg:=last.cane_kg;litres:=last.extracted_litres;starts:=last.started_at;ends:=last.ended_at;seconds:=last.duration_seconds;
 end if;
 insert into public.production_measurements(id,company_id,batch_id,version,previous_id,state,batch_reference,batch_date,cane_inputs,cane_kg,extracted_litres,started_at,ended_at,duration_seconds,reason,recorded_by) values(rid,p_company,bid,coalesce(last.version,0)+1,last.id,case when op='record' then 'recorded' else 'withdrawn' end,e.reference,e.date,inputs,kg,litres,starts,ends,seconds,trim(p_command->>'reason'),auth.uid());
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'manufacturing.measurement_'||op,rid,jsonb_build_object('batch_id',bid,'version',coalesce(last.version,0)+1,'previous_id',last.id,'request_key',p_key));
 insert into cane_private.measurement_requests values(p_company,p_key,p_command,rid);return rid;
end$$;
create function public.measurement_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language sql security invoker set search_path='' as $$select cane_private.measurement_command(p_company,p_key,p_command)$$;
create function cane_private.measurement_snapshot(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$begin
 if not cane_private.has_role(p_company,array['administrator','accountant','production']) then raise exception 'Production or finance access required';end if;
 if (select count(*) from public.production_measurements where company_id=p_company)>6000 or (select count(*) from public.operation_events where company_id=p_company)>2000 then raise exception 'Measurement snapshot capacity reached; managed reporting required';end if;
 return jsonb_build_object('batches',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'reference',e.reference,'date',e.date,'reversed',e.reversal_id is not null,'reversed_on',(select posting_date from public.journals where company_id=p_company and id=e.reversal_id),'inputs',(select coalesce(jsonb_agg(jsonb_build_object('item_id',i.id,'name',i.name,'sku',i.sku,'kind',i.kind,'unit',i.unit,'quantity',a->>'quantity')),'[]') from jsonb_array_elements(coalesce(e.detail->'actual_inputs','[]')) a join public.stock_items i on i.company_id=p_company and i.id=(a->>'item_id')::uuid)) order by e.date desc,e.id) from public.operation_events e where company_id=p_company and kind='production'),'[]'),'measurements',coalesce((select jsonb_agg((to_jsonb(m)-array['company_id','cane_kg','extracted_litres'])||jsonb_build_object('cane_kg',m.cane_kg::text,'extracted_litres',m.extracted_litres::text) order by m.batch_id,m.version desc) from public.production_measurements m where company_id=p_company),'[]'));
end$$;
create function public.measurement_snapshot(p_company uuid) returns jsonb language sql stable security invoker set search_path='' as $$select cane_private.measurement_snapshot(p_company)$$;
revoke all on function cane_private.measurement_command(uuid,uuid,jsonb),public.measurement_command(uuid,uuid,jsonb),cane_private.measurement_snapshot(uuid),public.measurement_snapshot(uuid) from public,anon,authenticated;
grant execute on function cane_private.measurement_command(uuid,uuid,jsonb),public.measurement_command(uuid,uuid,jsonb),cane_private.measurement_snapshot(uuid),public.measurement_snapshot(uuid) to authenticated;

create or replace function cane_private.company_export(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_result jsonb:='{}';v_table text;v_rows jsonb;v_expr text;v_schema text;v_count bigint;
begin
 if not cane_private.has_role(p_company,array['administrator']) then raise exception 'Administrator required for company export';end if;
 foreach v_table in array array['companies','accounts','fiscal_periods','journals','journal_lines','customers','products','sales_settings','sales_invoices','sales_receipts','sales_credit_notes','pos_sales','sales_schedules','sales_schedule_occurrences','suppliers','stock_items','operation_settings','recipes','stock_locations','operation_events','stock_lots','production_measurements','sales_returns','inventory_control_settings','stock_counts','invoice_automation','company_profiles','bank_reconciliations','receipt_attachments','business_documents','cash_flow_reviews','staff_directory','setup_imports','acceptance_runs','acceptance_results','acceptance_issues','audit_events','sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests','cash_flow_requests','setup_requests','acceptance_requests','return_requests','count_requests','automation_requests','location_requests','measurement_requests'] loop
  v_schema:=case when v_table in ('sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests','cash_flow_requests','setup_requests','acceptance_requests','return_requests','count_requests','automation_requests','location_requests','measurement_requests') then 'cane_private' else 'public' end;
  execute format('select count(*) from %I.%I where %I=$1',v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_count using p_company;
  if v_count>50000 then raise exception 'Company export table limit exceeded; use a managed database backup';end if;
  select 'to_jsonb(t)'||coalesce(string_agg(format(' || jsonb_build_object(%L,t.%I::text)',column_name,column_name),''),'') into v_expr from information_schema.columns where table_schema=v_schema and table_name=v_table and data_type='numeric';
  execute format('select coalesce(jsonb_agg(%s),''[]''::jsonb) from %I.%I t where %I=$1',v_expr,v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_rows using p_company;
  v_result:=v_result||jsonb_build_object(v_table,v_rows);
 end loop;
 return jsonb_build_object('format','caneflow-company-v1','company_id',p_company,'schema_version','production_measurements_v10','exported_at',now(),'tables',v_result);
end; $$;
commit;
