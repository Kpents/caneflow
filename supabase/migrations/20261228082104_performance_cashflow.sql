begin;
create table public.cash_flow_reviews(
 company_id uuid not null references public.companies(id),journal_id uuid not null,
 cash_accounts uuid[] not null,lines jsonb not null check(jsonb_typeof(lines)='array'),
 reason text not null check(length(trim(reason)) between 3 and 500),version integer not null default 1 check(version>0),
 reviewed_by uuid not null references auth.users(id),reviewed_at timestamptz not null default now(),
 primary key(company_id,journal_id),foreign key(company_id,journal_id) references public.journals(company_id,id));
create index cash_flow_reviews_actor_idx on public.cash_flow_reviews(reviewed_by);
alter table public.cash_flow_reviews enable row level security;
revoke all on public.cash_flow_reviews from public,anon,authenticated;
create table cane_private.cash_flow_requests(company_id uuid not null references public.companies(id),key uuid not null,request jsonb not null,result uuid not null,primary key(company_id,key));
alter table cane_private.cash_flow_requests enable row level security;
revoke all on cane_private.cash_flow_requests from public,anon,authenticated;
create function cane_private.review_cash_flow(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare j public.journals;s public.sales_settings;old public.cash_flow_reviews;req cane_private.cash_flow_requests;a uuid[];x jsonb;lines jsonb:='[]';seen text[]:='{}';cash_in numeric;cash_out numeric;inflow numeric:=0;outflow numeric:=0;v_in numeric;v_out numeric;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Not authorized';end if;
 if p_key is null or octet_length(p_command::text)>20000 then raise exception 'Invalid review command';end if;
 perform 1 from public.companies where id=p_company for update;
 select * into req from cane_private.cash_flow_requests where company_id=p_company and key=p_key;
 if found then if req.request<>p_command then raise exception 'Retry key conflicts';end if;return req.result;end if;
 select * into j from public.journals where company_id=p_company and id=(p_command->>'journal_id')::uuid and state='posted';
 if not found or j.reversal_of is not null then raise exception 'Review the original posted company journal; reversals inherit its classification';end if;
 select * into s from public.sales_settings where company_id=p_company;if not found then raise exception 'Configure cash account mappings first';end if;
 select array_agg(distinct id order by id) into a from unnest(array[s.cash,s.bank,s.mobile_money]) id;
 select coalesce(sum(debit),0),coalesce(sum(credit),0) into cash_in,cash_out from public.journal_lines where company_id=p_company and journal_id=j.id and account_id=any(a);
 if cash_in+cash_out=0 then raise exception 'Journal has no mapped cash activity';end if;
 select * into old from public.cash_flow_reviews where company_id=p_company and journal_id=j.id;
 if coalesce(old.version,0) is distinct from (p_command->>'version')::integer then raise exception 'Cash flow review changed; reload';end if;
 if jsonb_typeof(p_command->'lines') is distinct from 'array' or jsonb_array_length(p_command->'lines')>3 then raise exception 'Use up to three activity categories';end if;
 for x in select value from jsonb_array_elements(p_command->'lines') loop
  if coalesce(x->>'category','') not in ('operating','investing','financing') or x->>'category'=any(seen) then raise exception 'Use each cash flow category once';end if;
  seen:=array_append(seen,x->>'category');
  if jsonb_typeof(x->'inflow') is distinct from 'string' or jsonb_typeof(x->'outflow') is distinct from 'string' or coalesce(x->>'inflow','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' or coalesce(x->>'outflow','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Use exact nonnegative decimal strings';end if;
  v_in:=(x->>'inflow')::numeric;v_out:=(x->>'outflow')::numeric;
  if v_in+v_out=0 then raise exception 'Omit empty categories';end if;
  inflow:=inflow+v_in;outflow:=outflow+v_out;
  lines:=lines||jsonb_build_array(jsonb_build_object('category',x->>'category','inflow',v_in::numeric(20,4)::text,'outflow',v_out::numeric(20,4)::text));
 end loop;
 if inflow-outflow<>cash_in-cash_out or inflow>cash_in or outflow>cash_out then raise exception 'Classification must reconcile to mapped cash movement and cannot exceed gross cash entries';end if;
 if length(trim(coalesce(p_command->>'reason',''))) not between 3 and 500 then raise exception 'Explain the reviewed classification (3–500 characters)';end if;
 insert into public.cash_flow_reviews(company_id,journal_id,cash_accounts,lines,reason,reviewed_by) values(p_company,j.id,a,lines,trim(p_command->>'reason'),auth.uid())
 on conflict(company_id,journal_id) do update set cash_accounts=excluded.cash_accounts,lines=excluded.lines,reason=excluded.reason,reviewed_by=excluded.reviewed_by,reviewed_at=now(),version=cash_flow_reviews.version+1;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'report.cash_flow_review',j.id,jsonb_build_object('request_key',p_key,'before',to_jsonb(old),'after',jsonb_build_object('cash_accounts',a,'lines',lines,'reason',trim(p_command->>'reason'),'version',coalesce(old.version,0)+1)));
 insert into cane_private.cash_flow_requests values(p_company,p_key,p_command,j.id);return j.id;
end;$$;
create function public.review_cash_flow(p_company uuid,p_key uuid,p_command jsonb) returns uuid language sql security invoker set search_path='' as $$select cane_private.review_cash_flow(p_company,p_key,p_command)$$;
revoke all on function cane_private.review_cash_flow(uuid,uuid,jsonb),public.review_cash_flow(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function cane_private.review_cash_flow(uuid,uuid,jsonb),public.review_cash_flow(uuid,uuid,jsonb) to authenticated;
create or replace function cane_private.business_snapshot(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$ begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Not authorized';end if;
 if (select count(*) from public.cash_flow_reviews where company_id=p_company)>2000 then raise exception 'Cash flow review snapshot limit reached';end if;
 return jsonb_build_object('ledger',cane_private.accounting_snapshot(p_company),'sales',cane_private.sales_snapshot(p_company),'operations',cane_private.operation_snapshot(p_company),'cashFlowReviews',coalesce((select jsonb_agg(to_jsonb(r)-'company_id' order by r.journal_id) from public.cash_flow_reviews r where company_id=p_company),'[]'::jsonb));end $$;

create or replace function cane_private.operation_snapshot(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$ declare f boolean:=cane_private.has_role(p_company,array['administrator','accountant']);begin
 if not cane_private.has_role(p_company,array['administrator','accountant','inventory','production']) then raise exception 'Not authorized';end if;
 if (select count(*) from public.operation_events where company_id=p_company)>2000 or (select count(*) from public.stock_lots where company_id=p_company)>3000 or (select count(*) from public.stock_items where company_id=p_company)>1000 or (select count(*) from public.suppliers where company_id=p_company)>1000 or (select count(*) from public.recipes where company_id=p_company)>500 then raise exception 'Operational snapshot limit reached; pagination required';end if;
 return jsonb_build_object(
 'suppliers',case when f then coalesce((select jsonb_agg(to_jsonb(x)-'company_id' order by x.name) from public.suppliers x where company_id=p_company),'[]') else '[]'::jsonb end,
 'items',coalesce((select jsonb_agg((to_jsonb(x)-array['company_id','minimum'])||jsonb_build_object('minimum',x.minimum::text,'on_hand',coalesce((select sum(remaining) from public.stock_lots where company_id=p_company and item_id=x.id),0)::text) order by x.name) from public.stock_items x where x.company_id=p_company),'[]'),
 'lots',coalesce((select jsonb_agg((to_jsonb(x)-array['company_id','quantity','remaining','value','remaining_value'])||jsonb_build_object('quantity',x.quantity::text,'remaining',x.remaining::text,'value',case when f then x.value::text else null end,'remaining_value',case when f then x.remaining_value::text else null end) order by x.expires_on nulls last,x.received_on,x.id) from public.stock_lots x where company_id=p_company),'[]'),
 'recipes',coalesce((select jsonb_agg(to_jsonb(x)-'company_id' order by x.name) from public.recipes x where company_id=p_company),'[]'),
 'events',coalesce((select jsonb_agg((to_jsonb(x)-array['company_id','amount','detail'])||jsonb_build_object('amount',case when f then x.amount::text else null end,'detail',case when f then x.detail||jsonb_build_object('reversed_on',(select posting_date from public.journals where company_id=p_company and id=x.reversal_id)) else jsonb_build_object('recipe',x.detail->'recipe','reversed_on',(select posting_date from public.journals where company_id=p_company and id=x.reversal_id),'notes',x.detail->>'notes','actual_inputs',x.detail->'actual_inputs','inbound',(select jsonb_agg(i-'cost') from jsonb_array_elements(coalesce(x.detail->'inbound','[]')) i)) end,'paid',case when f then coalesce((select sum(amount) from public.operation_events where company_id=p_company and kind='payment' and document_id=x.id and reversal_id is null),0)::text else null end) order by x.date desc,x.created_at desc) from public.operation_events x where x.company_id=p_company and (f or x.kind='production')),'[]'),
 'settings',case when f then (select to_jsonb(x)-'company_id' from public.operation_settings x where company_id=p_company) else null end,
 'accounts',case when f then coalesce((select jsonb_agg(jsonb_build_object('id',id,'code',code,'name',name,'kind',kind) order by code) from public.accounts where company_id=p_company and active),'[]') else '[]'::jsonb end,
 'products',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'sku',sku,'size_ml',size_ml) order by name,size_ml) from public.products where company_id=p_company),'[]'));
end $$;

create or replace function cane_private.company_export(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_result jsonb:='{}';v_table text;v_rows jsonb;v_expr text;v_schema text;v_count bigint;
begin
 if not cane_private.has_role(p_company,array['administrator']) then raise exception 'Administrator required for company export';end if;
 foreach v_table in array array['companies','accounts','fiscal_periods','journals','journal_lines','customers','products','sales_settings','sales_invoices','sales_receipts','sales_credit_notes','pos_sales','sales_schedules','sales_schedule_occurrences','suppliers','stock_items','operation_settings','recipes','operation_events','stock_lots','company_profiles','bank_reconciliations','receipt_attachments','business_documents','cash_flow_reviews','audit_events','sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests','cash_flow_requests'] loop
  v_schema:=case when v_table in ('sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests','cash_flow_requests') then 'cane_private' else 'public' end;
  execute format('select count(*) from %I.%I where %I=$1',v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_count using p_company;
  if v_count>50000 then raise exception 'Company export table limit exceeded; use a managed database backup';end if;
  select 'to_jsonb(t)'||coalesce(string_agg(format(' || jsonb_build_object(%L,t.%I::text)',column_name,column_name),''),'') into v_expr from information_schema.columns where table_schema=v_schema and table_name=v_table and data_type='numeric';
  execute format('select coalesce(jsonb_agg(%s),''[]''::jsonb) from %I.%I t where %I=$1',v_expr,v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_rows using p_company;
  v_result:=v_result||jsonb_build_object(v_table,v_rows);
 end loop;
 return jsonb_build_object('format','caneflow-company-v1','company_id',p_company,'schema_version','performance_cashflow_v3','exported_at',now(),'tables',v_result);
end; $$;


commit;
