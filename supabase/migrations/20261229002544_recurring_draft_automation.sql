begin;
create table public.invoice_automation(
 company_id uuid primary key references public.companies(id),enabled boolean not null default false,owner_id uuid not null references auth.users(id),version integer not null default 1,max_per_run integer not null check(max_per_run between 1 and 10),reason text not null check(length(trim(reason)) between 3 and 400),updated_by uuid not null references auth.users(id),updated_at timestamptz not null default now(),last_run_at timestamptz,last_status text not null default 'Not run',generated integer not null default 0 check(generated>=0)
);
create index invoice_automation_owner on public.invoice_automation(owner_id);create index invoice_automation_updater on public.invoice_automation(updated_by);
create table cane_private.automation_requests(company_id uuid not null references public.companies(id),key uuid not null,request jsonb not null,result uuid not null,primary key(company_id,key));
alter table public.invoice_automation enable row level security;alter table cane_private.automation_requests enable row level security;
revoke all on public.invoice_automation,cane_private.automation_requests from public,anon,authenticated;
create function cane_private.draft_scheduler_available() returns boolean language plpgsql stable security definer set search_path='' as $$declare available boolean;begin
 if not exists(select 1 from pg_catalog.pg_extension where extname='pg_cron') then return false;end if;
 execute 'select exists(select 1 from cron.job where jobname=$1 and active and command=$2)' into available using 'caneflow-recurring-drafts','select cane_private.generate_due_drafts();';return available;
end$$;
create function cane_private.automation_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$declare rec public.invoice_automation;req cane_private.automation_requests;begin
 if not cane_private.has_role(p_company,array['administrator']) then raise exception 'Administrator required for recurring automation';end if;
 if p_key is null or octet_length(p_command::text)>3000 or exists(select 1 from jsonb_object_keys(p_command) k where k not in ('enabled','version','max_per_run','reason','confirmed')) then raise exception 'Invalid automation settings';end if;
 perform 1 from public.companies where id=p_company and environment='development' for update;if not found then raise exception 'Automatic drafts are development-only until production approval';end if;
 select * into req from cane_private.automation_requests where company_id=p_company and key=p_key;if found then if req.request<>p_command then raise exception 'Automation retry key conflicts';end if;return req.result;end if;
 select * into rec from public.invoice_automation where company_id=p_company;
 if coalesce(rec.version,0) is distinct from (p_command->>'version')::integer then raise exception 'Automation settings changed; reload';end if;
 if jsonb_typeof(p_command->'enabled') is distinct from 'boolean' or coalesce(p_command->>'max_per_run','') !~ '^(10|[1-9])$' or length(trim(coalesce(p_command->>'reason',''))) not between 3 and 400 or p_command->>'confirmed' is distinct from 'true' then raise exception 'Review the enable/disable decision, 1–10 draft limit and reason';end if;
 if p_command->>'enabled'='true' and not cane_private.draft_scheduler_available() then raise exception 'Automatic draft scheduling is unavailable; use manual generation until the scheduler is configured';end if;
 if p_command->>'enabled'='true' and (select count(*) from cane_private.automation_requests where company_id=p_company)>=4000 then raise exception 'Automation settings history capacity reached';end if;
 insert into public.invoice_automation(company_id,enabled,owner_id,max_per_run,reason,updated_by) values(p_company,(p_command->>'enabled')::boolean,auth.uid(),(p_command->>'max_per_run')::integer,trim(p_command->>'reason'),auth.uid()) on conflict(company_id) do update set enabled=excluded.enabled,owner_id=excluded.owner_id,max_per_run=excluded.max_per_run,reason=excluded.reason,updated_by=excluded.updated_by,updated_at=now(),version=invoice_automation.version+1,last_status=case when excluded.enabled then 'Enabled; awaiting scheduled run' else 'Paused by administrator' end;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'automation.settings',p_company,jsonb_build_object('request_key',p_key,'enabled',p_command->'enabled','max_per_run',p_command->'max_per_run','reason',p_command->>'reason','previous',to_jsonb(rec)));
 insert into cane_private.automation_requests values(p_company,p_key,p_command,p_company);return p_company;
end$$;
-- Only the trusted database scheduler/maintainer can execute this worker. Clients cannot supply an actor or a tenant.
create function cane_private.generate_due_drafts() returns integer language plpgsql security definer set search_path='' set TimeZone='UTC' as $$
declare cfg public.invoice_automation;s public.sales_schedules;previous_sub text:=current_setting('request.jwt.claim.sub',true);done integer:=0;company_done integer;valid_owner boolean;failed boolean;created_ids jsonb;new_draft uuid;current_date_utc date:=(now() at time zone 'UTC')::date;
begin
 if not pg_catalog.pg_try_advisory_xact_lock(735910412678::bigint) then return 0;end if;
 for cfg in select * from public.invoice_automation where enabled order by last_run_at nulls first,company_id limit 100 loop
  exit when done>=50;company_done:=0;failed:=false;created_ids:='[]';
  begin
   perform 1 from public.companies where id=cfg.company_id for update;
   select * into cfg from public.invoice_automation where company_id=cfg.company_id;
   if not cfg.enabled then continue;end if;
   select exists(select 1 from public.memberships m join auth.users u on u.id=m.user_id where m.company_id=cfg.company_id and m.user_id=cfg.owner_id and m.role='administrator' and (to_jsonb(u)->>'deleted_at') is null and coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false)=false and ((to_jsonb(u)->>'banned_until') is null or (to_jsonb(u)->>'banned_until')::timestamptz<=now())) and exists(select 1 from public.companies where id=cfg.company_id and environment='development') into valid_owner;
   if not valid_owner then
    update public.invoice_automation set enabled=false,version=version+1,last_run_at=now(),last_status='Paused: owner access or development environment requires review' where company_id=cfg.company_id;
    insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(cfg.company_id,cfg.owner_id,'automation.paused',cfg.company_id,jsonb_build_object('origin','database_scheduler','reason','Owner access or environment requires review'));continue;
   end if;
   perform set_config('request.jwt.claim.sub',cfg.owner_id::text,true);
   for s in select * from public.sales_schedules where company_id=cfg.company_id and active and next_date<=current_date_utc and (ends_on is null or next_date<=ends_on) order by next_date,id limit least(cfg.max_per_run,50-done) loop
    if (select count(*) from public.sales_invoices where company_id=cfg.company_id)>=1000 or (select count(*) from public.sales_schedule_occurrences where company_id=cfg.company_id)>=5000 then raise exception 'Recurring draft capacity reached';end if;
    new_draft:=gen_random_uuid();perform cane_private.sales_extra_command(cfg.company_id,gen_random_uuid(),jsonb_build_object('action','schedule_generate','id',s.id,'version',s.version,'invoice_id',new_draft));company_done:=company_done+1;created_ids:=created_ids||jsonb_build_array(new_draft);
   end loop;
   update public.invoice_automation set last_run_at=now(),last_status=case when company_done=0 then 'Checked; no due schedules' else 'Generated '||company_done::text||' draft(s); staff review required' end,generated=generated+company_done where company_id=cfg.company_id;
  exception when others then
   company_done:=0;failed:=true;created_ids:='[]';
   update public.invoice_automation set enabled=false,version=version+1,last_run_at=now(),last_status='Paused after generation error; review schedules and capacity' where company_id=cfg.company_id and version=cfg.version and owner_id=cfg.owner_id and enabled;
  end;
  perform set_config('request.jwt.claim.sub',coalesce(previous_sub,''),true);
  if company_done>0 or failed then insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(cfg.company_id,cfg.owner_id,'automation.scheduled',cfg.company_id,jsonb_build_object('origin','database_scheduler','drafts',company_done,'invoice_ids',created_ids,'generation_failed',failed));end if;
  done:=done+company_done;
 end loop;
 perform set_config('request.jwt.claim.sub',coalesce(previous_sub,''),true);return done;
exception when others then perform set_config('request.jwt.claim.sub',coalesce(previous_sub,''),true);raise;
end$$;
create function cane_private.automation_snapshot(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$begin
 if not cane_private.has_role(p_company,array['administrator']) then raise exception 'Administrator required for recurring automation';end if;
 return jsonb_build_object('settings',(select to_jsonb(s)-'company_id' from public.invoice_automation s where company_id=p_company),'available',cane_private.draft_scheduler_available(),'due_schedules',(select count(*) from public.sales_schedules where company_id=p_company and active and next_date<=current_date and (ends_on is null or next_date<=ends_on)));
end$$;
create function public.automation_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language sql security invoker set search_path='' as $$select cane_private.automation_command(p_company,p_key,p_command)$$;
create function public.automation_snapshot(p_company uuid) returns jsonb language sql stable security invoker set search_path='' as $$select cane_private.automation_snapshot(p_company)$$;
revoke all on function cane_private.draft_scheduler_available(),cane_private.generate_due_drafts(),cane_private.automation_command(uuid,uuid,jsonb),public.automation_command(uuid,uuid,jsonb),cane_private.automation_snapshot(uuid),public.automation_snapshot(uuid) from public,anon,authenticated;
grant execute on function cane_private.automation_command(uuid,uuid,jsonb),public.automation_command(uuid,uuid,jsonb),cane_private.automation_snapshot(uuid),public.automation_snapshot(uuid) to authenticated;
-- PGlite recovery/test databases do not provide pg_cron. Hosted Supabase installs the native SQL-only scheduler.
do $$begin
 if exists(select 1 from pg_catalog.pg_available_extensions where name='pg_cron') then
  execute 'create extension if not exists pg_cron with schema pg_catalog';
  execute 'grant usage on schema cron to postgres';
  execute 'grant all privileges on all tables in schema cron to postgres';
  execute 'revoke all on schema cron from public,anon,authenticated';
  execute 'select cron.schedule($1,$2,$3)' using 'caneflow-recurring-drafts','*/15 * * * *','select cane_private.generate_due_drafts();';
 end if;
end$$;

create or replace function cane_private.company_export(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_result jsonb:='{}';v_table text;v_rows jsonb;v_expr text;v_schema text;v_count bigint;
begin
 if not cane_private.has_role(p_company,array['administrator']) then raise exception 'Administrator required for company export';end if;
 foreach v_table in array array['companies','accounts','fiscal_periods','journals','journal_lines','customers','products','sales_settings','sales_invoices','sales_receipts','sales_credit_notes','pos_sales','sales_schedules','sales_schedule_occurrences','suppliers','stock_items','operation_settings','recipes','operation_events','stock_lots','sales_returns','inventory_control_settings','stock_counts','invoice_automation','company_profiles','bank_reconciliations','receipt_attachments','business_documents','cash_flow_reviews','staff_directory','setup_imports','acceptance_runs','acceptance_results','acceptance_issues','audit_events','sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests','cash_flow_requests','setup_requests','acceptance_requests','return_requests','count_requests','automation_requests'] loop
  v_schema:=case when v_table in ('sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests','cash_flow_requests','setup_requests','acceptance_requests','return_requests','count_requests','automation_requests') then 'cane_private' else 'public' end;
  execute format('select count(*) from %I.%I where %I=$1',v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_count using p_company;
  if v_count>50000 then raise exception 'Company export table limit exceeded; use a managed database backup';end if;
  select 'to_jsonb(t)'||coalesce(string_agg(format(' || jsonb_build_object(%L,t.%I::text)',column_name,column_name),''),'') into v_expr from information_schema.columns where table_schema=v_schema and table_name=v_table and data_type='numeric';
  execute format('select coalesce(jsonb_agg(%s),''[]''::jsonb) from %I.%I t where %I=$1',v_expr,v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_rows using p_company;
  v_result:=v_result||jsonb_build_object(v_table,v_rows);
 end loop;
 return jsonb_build_object('format','caneflow-company-v1','company_id',p_company,'schema_version','recurring_automation_v8','exported_at',now(),'tables',v_result);
end; $$;
commit;
