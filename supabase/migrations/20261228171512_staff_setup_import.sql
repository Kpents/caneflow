begin;
create table public.staff_directory(id uuid primary key,company_id uuid not null references public.companies(id),staff_code text not null check(length(trim(staff_code)) between 1 and 40),name text not null check(length(trim(name)) between 1 and 150),position text not null default '' check(length(position)<=100),work_email text not null default '' check(length(work_email)<=254),work_phone text not null default '' check(length(work_phone)<=50),starts_on date check(isfinite(starts_on)),active boolean not null,version integer not null default 1 check(version>0),unique(company_id,id),unique(company_id,staff_code));
create table public.setup_imports(id uuid primary key,company_id uuid not null references public.companies(id),dataset text not null check(dataset in ('products','customers','suppliers','items','recipes','staff')),filename text not null check(length(filename) between 1 and 150),record_count integer not null check(record_count between 1 and 200),actor_id uuid not null references auth.users(id),created_at timestamptz not null default now(),unique(company_id,id));
create index setup_imports_actor_idx on public.setup_imports(actor_id);
create index setup_imports_company_date_idx on public.setup_imports(company_id,created_at desc);
create table cane_private.setup_requests(company_id uuid not null references public.companies(id),key uuid not null,request jsonb not null,result uuid not null,primary key(company_id,key));
alter table public.staff_directory enable row level security;alter table public.setup_imports enable row level security;alter table cane_private.setup_requests enable row level security;
revoke all on public.staff_directory,public.setup_imports,cane_private.setup_requests from public,anon,authenticated;
create function cane_private.setup_row(p_company uuid,p_dataset text,r jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare v_id uuid:=(r->>'id')::uuid;v integer;allowed text[];field text;target uuid;entry jsonb;inputs jsonb:='[]';n integer;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) or (p_dataset='staff' and not cane_private.has_role(p_company,array['administrator'])) then raise exception 'Not authorized';end if;
 if v_id is null or jsonb_typeof(r) is distinct from 'object' or jsonb_typeof(r->'version') is distinct from 'number' or coalesce(r->>'version','')!~ '^(0|[1-9][0-9]{0,8})$' or jsonb_typeof(r->'active') is distinct from 'boolean' then raise exception 'Record ID, integer version and explicit active flag required';end if;
 allowed:=array['id','version','active','_row'];
 if p_dataset='products' then allowed:=allowed||array['sku','name','size_ml','price','wholesale_price'];
 elsif p_dataset in ('customers','suppliers') then allowed:=allowed||array['name','email','phone','address'];
 elsif p_dataset='items' then allowed:=allowed||array['sku','name','kind','unit','minimum','product_sku'];
 elsif p_dataset='recipes' then allowed:=allowed||array['name','output_sku','inputs'];
 elsif p_dataset='staff' then allowed:=allowed||array['staff_code','name','position','work_email','work_phone','starts_on'];
 else raise exception 'Unsupported setup dataset';end if;
 if exists(select 1 from jsonb_object_keys(r) k where not(k=any(allowed))) then raise exception 'Unexpected setup field';end if;
 foreach field in array allowed loop
  if field not in ('id','version','active','_row','size_ml','inputs','wholesale_price') and r ? field and (jsonb_typeof(r->field) is distinct from 'string' or length(r->>field)>500) then raise exception 'Invalid text field: %',field;end if;
 end loop;
 field:=case when p_dataset='staff' then 'work_email' else 'email' end;
 if length(coalesce(r->>field,''))>254 or (coalesce(r->>field,'')<>'' and (r->>field)!~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') then raise exception 'Use a valid work/contact email or leave it blank';end if;
 if p_dataset='products' then
  if jsonb_typeof(r->'size_ml') is distinct from 'number' or coalesce(r->>'size_ml','')!~ '^[1-9][0-9]{0,6}$' then raise exception 'Bottle size must be a positive whole ml value';end if;
  return cane_private.sales_command(p_company,gen_random_uuid(),r||jsonb_build_object('action','product','source','Staff-reviewed CSV import'));
 elsif p_dataset in ('customers','suppliers') then
  if (r->>'version')::integer=0 then
   if p_dataset='customers' then select count(*) into n from public.customers where company_id=p_company and lower(trim(name))=lower(trim(r->>'name')) and lower(trim(email))=lower(trim(coalesce(r->>'email','')));
   else select count(*) into n from public.suppliers where company_id=p_company and lower(trim(name))=lower(trim(r->>'name')) and lower(trim(email))=lower(trim(coalesce(r->>'email','')));end if;
   if n>0 then raise exception 'Matching name/email already exists; export current records and use its ID/version to update';end if;
  end if;
  if p_dataset='customers' then return cane_private.sales_command(p_company,gen_random_uuid(),r||jsonb_build_object('action','customer'));end if;
  return cane_private.operation_command(p_company,gen_random_uuid(),r||jsonb_build_object('action','supplier'));
 elsif p_dataset='items' then
  if nullif(r->>'product_sku','') is not null then
   if r->>'kind'<>'finished' then raise exception 'Only finished stock items may link to a product';end if;
   select p.id into target from public.products p where company_id=p_company and sku=upper(trim(r->>'product_sku'));
   if not found then raise exception 'Product SKU not found in this company; import products first';end if;
  end if;
  return cane_private.operation_command(p_company,gen_random_uuid(),r||jsonb_build_object('action','item','product_id',target));
 elsif p_dataset='recipes' then
  select i.id into target from public.stock_items i where company_id=p_company and sku=upper(trim(r->>'output_sku')) and kind='finished' and active;
  if not found then raise exception 'Active finished output SKU not found; import stock items first';end if;
  if (r->>'version')::integer=0 and exists(select 1 from public.recipes where company_id=p_company and output_item=target and lower(trim(name))=lower(trim(r->>'name'))) then raise exception 'Matching recipe exists; use its exported ID/version';end if;
  if jsonb_typeof(r->'inputs') is distinct from 'array' or jsonb_array_length(r->'inputs') not between 1 and 40 then raise exception 'Use 1–40 recipe inputs';end if;
  for entry in select value from jsonb_array_elements(r->'inputs') loop
   if jsonb_typeof(entry) is distinct from 'object' or exists(select 1 from jsonb_object_keys(entry) k where k not in ('input_sku','quantity')) then raise exception 'Invalid recipe input fields';end if;
   select i.id into v_id from public.stock_items i where company_id=p_company and sku=upper(trim(entry->>'input_sku')) and kind in ('raw','packaging') and active;
   if not found then raise exception 'Active raw/packaging input SKU not found in this company';end if;
   inputs:=inputs||jsonb_build_array(jsonb_build_object('item_id',v_id,'quantity',entry->'quantity'));
  end loop;
  return cane_private.operation_command(p_company,gen_random_uuid(),r||jsonb_build_object('action','recipe','output_item',target,'inputs',inputs));
 else
  if exists(select 1 from public.staff_directory where staff_directory.id=v_id and company_id<>p_company) then raise exception 'Staff ID unavailable';end if;
  select version into v from public.staff_directory where staff_directory.id=v_id and company_id=p_company;
  if coalesce(v,0)<>(r->>'version')::integer then raise exception 'Staff record changed; export current IDs/versions';end if;
  insert into public.staff_directory(id,company_id,staff_code,name,position,work_email,work_phone,starts_on,active) values(v_id,p_company,upper(trim(r->>'staff_code')),trim(r->>'name'),trim(coalesce(r->>'position','')),trim(coalesce(r->>'work_email','')),trim(coalesce(r->>'work_phone','')),nullif(r->>'starts_on','')::date,(r->>'active')::boolean)
  on conflict(id) do update set staff_code=excluded.staff_code,name=excluded.name,position=excluded.position,work_email=excluded.work_email,work_phone=excluded.work_phone,starts_on=excluded.starts_on,active=excluded.active,version=staff_directory.version+1 where staff_directory.company_id=p_company;
  get diagnostics n=row_count;if n<>1 then raise exception 'Staff ID unavailable';end if;
  return v_id;
 end if;
end;$$;
create function cane_private.setup_import(p_company uuid,p_key uuid,p_command jsonb,p_preview boolean) returns jsonb language plpgsql security definer set search_path='' as $$
declare dataset text:=p_command->>'dataset';job uuid:=(p_command->>'id')::uuid;r jsonb;issues jsonb:='[]';seen uuid[]:='{}';i integer:=0;req cane_private.setup_requests;bad text;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) or (dataset='staff' and not cane_private.has_role(p_company,array['administrator'])) then raise exception 'Not authorized';end if;
 if dataset is null or dataset not in ('products','customers','suppliers','items','recipes','staff') or p_key is null or job is null or p_preview is null or jsonb_typeof(p_command->'rows') is distinct from 'array' or jsonb_array_length(p_command->'rows') not between 1 and 200 or octet_length(p_command::text)>250000 then raise exception 'Use 1–200 normalized setup records within the import limit';end if;
 if length(trim(coalesce(p_command->>'filename',''))) not between 1 and 150 then raise exception 'Filename required (up to 150 characters)';end if;
 perform 1 from public.companies where id=p_company for update;
 if not p_preview then
  if p_command->'confirmed' is distinct from 'true'::jsonb then raise exception 'Confirm the reviewed preview before importing';end if;
  select * into req from cane_private.setup_requests where company_id=p_company and key=p_key;
  if found then if req.request<>p_command then raise exception 'Import retry key conflicts';end if;return jsonb_build_object('id',req.result,'replayed',true);end if;
 end if;
 if (select count(*) from public.setup_imports where company_id=p_company)>=2000 then raise exception 'Import history limit reached; paginated setup tooling required';end if;
 begin
  for r in select value from jsonb_array_elements(p_command->'rows') loop
   i:=i+1;
   begin
    if (r->>'id')::uuid=any(seen) then raise exception 'Each record ID must appear only once';end if;seen:=array_append(seen,(r->>'id')::uuid);
    perform cane_private.setup_row(p_company,dataset,r);
   exception when others then
    bad:=case when sqlstate='23505' then 'A record ID, SKU or staff code already exists; export current records and use its ID/version.' when sqlstate in ('23502','23514') then 'A value violates field rules; review required fields, positive prices, sizes and valid dates.' when sqlstate in ('22P02','22007','22008') then 'A value has an invalid identifier, number or date format.' else left(sqlerrm,400) end;
    if not p_preview then raise exception 'Record %: %',i,bad;end if;
    issues:=issues||jsonb_build_array(jsonb_build_object('record',i,'message',bad));
   end;
  end loop;
  if (dataset='products' and (select count(*) from public.products where company_id=p_company)>1000) or (dataset='customers' and (select count(*) from public.customers where company_id=p_company)>1000) or (dataset='suppliers' and (select count(*) from public.suppliers where company_id=p_company)>1000) or (dataset='items' and (select count(*) from public.stock_items where company_id=p_company)>1000) or (dataset='recipes' and (select count(*) from public.recipes where company_id=p_company)>500) or (dataset='staff' and (select count(*) from public.staff_directory where company_id=p_company)>2000) then raise exception 'Dataset exceeds its setup snapshot limit; use smaller reviewed setup or paginated tooling';end if;
  if p_preview then raise exception using errcode='ZP001',message='Rollback setup preview';end if;
 exception when sqlstate 'ZP001' then null;
 end;
 if p_preview then return jsonb_build_object('valid',jsonb_array_length(issues)=0,'issues',issues,'records',i);end if;
 insert into public.setup_imports(id,company_id,dataset,filename,record_count,actor_id) values(job,p_company,dataset,trim(p_command->>'filename'),i,auth.uid());
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'setup.import',job,jsonb_build_object('dataset',dataset,'records',i,'request_key',p_key));
 insert into cane_private.setup_requests values(p_company,p_key,p_command,job);
 return jsonb_build_object('id',job,'records',i,'replayed',false);
end;$$;
create function public.setup_import(p_company uuid,p_key uuid,p_command jsonb,p_preview boolean) returns jsonb language sql security invoker set search_path='' as $$select cane_private.setup_import(p_company,p_key,p_command,p_preview)$$;
create function cane_private.setup_snapshot(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$declare a boolean:=cane_private.has_role(p_company,array['administrator']);begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Not authorized';end if;
 if (select count(*) from public.staff_directory where company_id=p_company)>2000 or (select count(*) from public.setup_imports where company_id=p_company)>2000 then raise exception 'Setup snapshot limit reached; pagination required';end if;
 return jsonb_build_object('sales',cane_private.sales_snapshot(p_company),'operations',cane_private.operation_snapshot(p_company),'staff',case when a then coalesce((select jsonb_agg(to_jsonb(s)-'company_id' order by staff_code) from public.staff_directory s where company_id=p_company),'[]'::jsonb) else '[]'::jsonb end,'imports',coalesce((select jsonb_agg(to_jsonb(s)-'company_id' order by created_at desc,id) from public.setup_imports s where company_id=p_company and (a or dataset<>'staff')),'[]'::jsonb),'checks',jsonb_build_object('company_profile',exists(select 1 from public.company_profiles where company_id=p_company),'open_periods',(select count(*) from public.fiscal_periods where company_id=p_company and not locked),'opening_events',(select count(*) from public.operation_events where company_id=p_company and kind='opening' and reversal_id is null),'individual_access',(select count(*) from public.memberships where company_id=p_company)));
end;$$;
create function public.setup_snapshot(p_company uuid) returns jsonb language sql stable security invoker set search_path='' as $$select cane_private.setup_snapshot(p_company)$$;
revoke all on function cane_private.setup_row(uuid,text,jsonb) from public,anon,authenticated;
revoke all on function cane_private.setup_import(uuid,uuid,jsonb,boolean),public.setup_import(uuid,uuid,jsonb,boolean),cane_private.setup_snapshot(uuid),public.setup_snapshot(uuid) from public,anon,authenticated;
grant execute on function cane_private.setup_import(uuid,uuid,jsonb,boolean),public.setup_import(uuid,uuid,jsonb,boolean),cane_private.setup_snapshot(uuid),public.setup_snapshot(uuid) to authenticated;

create or replace function cane_private.company_export(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_result jsonb:='{}';v_table text;v_rows jsonb;v_expr text;v_schema text;v_count bigint;
begin
 if not cane_private.has_role(p_company,array['administrator']) then raise exception 'Administrator required for company export';end if;
 foreach v_table in array array['companies','accounts','fiscal_periods','journals','journal_lines','customers','products','sales_settings','sales_invoices','sales_receipts','sales_credit_notes','pos_sales','sales_schedules','sales_schedule_occurrences','suppliers','stock_items','operation_settings','recipes','operation_events','stock_lots','company_profiles','bank_reconciliations','receipt_attachments','business_documents','cash_flow_reviews','staff_directory','setup_imports','audit_events','sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests','cash_flow_requests','setup_requests'] loop
  v_schema:=case when v_table in ('sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests','cash_flow_requests','setup_requests') then 'cane_private' else 'public' end;
  execute format('select count(*) from %I.%I where %I=$1',v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_count using p_company;
  if v_count>50000 then raise exception 'Company export table limit exceeded; use a managed database backup';end if;
  select 'to_jsonb(t)'||coalesce(string_agg(format(' || jsonb_build_object(%L,t.%I::text)',column_name,column_name),''),'') into v_expr from information_schema.columns where table_schema=v_schema and table_name=v_table and data_type='numeric';
  execute format('select coalesce(jsonb_agg(%s),''[]''::jsonb) from %I.%I t where %I=$1',v_expr,v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_rows using p_company;
  v_result:=v_result||jsonb_build_object(v_table,v_rows);
 end loop;
 return jsonb_build_object('format','caneflow-company-v1','company_id',p_company,'schema_version','staff_setup_v4','exported_at',now(),'tables',v_result);
end; $$;



commit;
