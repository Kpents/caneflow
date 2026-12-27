-- Company setup and statement-to-ledger reconciliation. No financial posting or tax approval.
begin;
create table public.company_profiles (
 company_id uuid primary key references public.companies(id),
 legal_name text not null default '' check(length(legal_name)<=200),
 address text not null default '' check(length(address)<=1000),
 phone text not null default '' check(length(phone)<=80),
 email text not null default '' check(length(email)<=200),
 tax_status text not null default 'unconfirmed' check(tax_status in ('unconfirmed','registered','not_registered')),
 registration_number text not null default '' check(length(registration_number)<=100),
 version integer not null default 1
);
create table public.bank_reconciliations (
 id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies(id),
 account_id uuid not null, reference text not null check(length(trim(reference)) between 1 and 80),
 starts_on date not null, ends_on date not null, opening numeric(20,4) not null, closing numeric(20,4) not null,
 rows jsonb not null default '[]' check(jsonb_typeof(rows)='array'),
 state text not null default 'draft' check(state in ('draft','finalized')),
 version integer not null default 1, finalized_by uuid references auth.users(id), finalized_at timestamptz,
 book_closing numeric(20,4), unique(company_id,id),unique(company_id,reference),
 check(isfinite(starts_on) and isfinite(ends_on) and starts_on<=ends_on),
 foreign key(company_id,account_id) references public.accounts(company_id,id)
);
create index bank_reconciliations_account_dates on public.bank_reconciliations(company_id,account_id,ends_on);
create index bank_reconciliations_actor on public.bank_reconciliations(finalized_by);
create table cane_private.launch_requests(company_id uuid not null references public.companies(id),key uuid not null, request jsonb not null,result uuid not null,primary key(company_id,key));
alter table public.company_profiles enable row level security;
alter table public.bank_reconciliations enable row level security;
alter table cane_private.launch_requests enable row level security;
revoke all on public.company_profiles,public.bank_reconciliations,cane_private.launch_requests from public,anon,authenticated;
create function cane_private.protect_reconciliation() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='DELETE' or old.state='finalized' then raise exception 'Finalized reconciliation is immutable; record a subsequent correction and reconciliation'; end if;
 return new;
end; $$;
create trigger reconciliation_immutable before update or delete on public.bank_reconciliations for each row execute function cane_private.protect_reconciliation();
create function cane_private.launch_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare v_action text:=p_command->>'action'; v_id uuid; v_old cane_private.launch_requests; v_rec public.bank_reconciliations;
 v_row jsonb; v_line public.journal_lines; v_date date; v_start date; v_end date; v_open numeric; v_close numeric; v_sum numeric:=0; v_book numeric; v_unmatched numeric;
 v_prior public.bank_reconciliations; v_first date; v_seen text[]:='{}'; v_lines uuid[]:='{}'; v_amount numeric;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Finance access required'; end if;
 if p_key is null or p_command is null or octet_length(p_command::text)>250000 or jsonb_typeof(p_command)<>'object' then raise exception 'Command and retry key required'; end if;
 perform 1 from public.companies where id=p_company for update;
 select * into v_old from cane_private.launch_requests where company_id=p_company and key=p_key;
 if found then if v_old.request<>p_command then raise exception 'Retry key reused for another command'; end if;return v_old.result;end if;
 if v_action='profile' then
  if not cane_private.has_role(p_company,array['administrator']) then raise exception 'Administrator required';end if;
  insert into public.company_profiles(company_id) values(p_company) on conflict do nothing;
  if (select version from public.company_profiles where company_id=p_company)<>coalesce((p_command->>'version')::integer,1) then raise exception 'Company details changed; reload';end if;
  update public.company_profiles set legal_name=trim(coalesce(p_command->>'legal_name','')),address=trim(coalesce(p_command->>'address','')),phone=trim(coalesce(p_command->>'phone','')),email=trim(coalesce(p_command->>'email','')),registration_number=trim(coalesce(p_command->>'registration_number','')),tax_status=coalesce(p_command->>'tax_status','unconfirmed'),version=version+1 where company_id=p_company;
  v_id:=p_company;
 elsif v_action in ('reconciliation_save','reconciliation_finalize') then
  v_id:=(p_command->>'id')::uuid;
  if v_id is null then raise exception 'Reconciliation ID required';end if;
  if exists(select 1 from public.bank_reconciliations where id=v_id and company_id<>p_company) then raise exception 'Reconciliation ID unavailable';end if;
  select * into v_rec from public.bank_reconciliations where company_id=p_company and id=v_id;
  if v_action='reconciliation_save' then
   if v_rec.state='finalized' then raise exception 'Finalized reconciliation is immutable';end if;
   if v_rec.id is not null and v_rec.version is distinct from (p_command->>'version')::integer then raise exception 'Reconciliation changed; reload';end if;
   v_start:=(p_command->>'starts_on')::date;v_end:=(p_command->>'ends_on')::date;
   if v_start is null or v_end is null or not isfinite(v_start) or not isfinite(v_end) or v_start>v_end or v_end>current_date then raise exception 'Use a finite completed statement date range';end if;
   if not exists(select 1 from public.accounts where company_id=p_company and id=(p_command->>'account_id')::uuid and kind='Asset' and active) then raise exception 'Active company asset account required';end if;
   if jsonb_typeof(p_command->'opening') is distinct from 'string' or jsonb_typeof(p_command->'closing') is distinct from 'string' or coalesce(p_command->>'opening','') !~ '^-?(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' or coalesce(p_command->>'closing','') !~ '^-?(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Balances must be exact decimal strings';end if;
   if jsonb_typeof(p_command->'rows') is distinct from 'array' or jsonb_array_length(p_command->'rows')>500 then raise exception 'Statement requires up to 500 rows';end if;
   for v_row in select value from jsonb_array_elements(p_command->'rows') loop
    if coalesce(v_row->>'id','')='' or v_row->>'id'=any(v_seen) or length(v_row->>'id')>80 then raise exception 'Unique statement row IDs required';end if;
    v_seen:=array_append(v_seen,v_row->>'id');
    v_date:=(v_row->>'date')::date;
    if v_date is null or not isfinite(v_date) or v_date not between v_start and v_end then raise exception 'Statement row outside date range';end if;
    if jsonb_typeof(v_row->'amount') is distinct from 'string' or coalesce(v_row->>'amount','') !~ '^-?(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' or (v_row->>'amount')::numeric=0 then raise exception 'Nonzero exact statement amount required';end if;
    if length(coalesce(v_row->>'description','')) not between 1 and 300 then raise exception 'Statement description required (300 characters maximum)';end if;
   end loop;
   insert into public.bank_reconciliations(id,company_id,account_id,reference,starts_on,ends_on,opening,closing,rows)
    values(v_id,p_company,(p_command->>'account_id')::uuid,trim(p_command->>'reference'),v_start,v_end,(p_command->>'opening')::numeric,(p_command->>'closing')::numeric,p_command->'rows')
    on conflict(id) do update set reference=excluded.reference,account_id=excluded.account_id,starts_on=excluded.starts_on,ends_on=excluded.ends_on,opening=excluded.opening,closing=excluded.closing,rows=excluded.rows,version=public.bank_reconciliations.version+1;
   -- The ID must never belong to another tenant, including via an upsert.
   if not exists(select 1 from public.bank_reconciliations where id=v_id and company_id=p_company) then raise exception 'Reconciliation ID unavailable';end if;
  else
   if v_rec.id is null or v_rec.state<>'draft' then raise exception 'Draft reconciliation required';end if;
   if v_rec.version is distinct from (p_command->>'version')::integer then raise exception 'Reconciliation changed; reload';end if;
   select * into v_prior from public.bank_reconciliations where company_id=p_company and account_id=v_rec.account_id and state='finalized' order by ends_on desc limit 1;
   if v_prior.id is not null and v_rec.starts_on<>v_prior.ends_on+1 then raise exception 'Continue the previous statement on the following day';end if;
   select min(starts_on) into v_first from public.bank_reconciliations where company_id=p_company and account_id=v_rec.account_id and state='finalized';
   v_first:=coalesce(v_first,v_rec.starts_on);
   select coalesce(sum(l.debit-l.credit),0) into v_open from public.journal_lines l join public.journals j on j.id=l.journal_id where l.company_id=p_company and l.account_id=v_rec.account_id and j.state='posted' and j.posting_date<v_rec.starts_on;
   if v_rec.opening<>coalesce(v_prior.closing,v_open) then raise exception 'Opening balance must continue previous statement, or equal pre-statement book balance for the first statement';end if;
   select coalesce(sum(l.debit-l.credit),0) into v_book from public.journal_lines l join public.journals j on j.id=l.journal_id where l.company_id=p_company and l.account_id=v_rec.account_id and j.state='posted' and j.posting_date<=v_rec.ends_on;
   for v_row in select value from jsonb_array_elements(v_rec.rows) loop
    v_amount:=(v_row->>'amount')::numeric;v_sum:=v_sum+v_amount;
    if nullif(v_row->>'line_id','') is null then raise exception 'Every statement row must match a posted ledger line; post fees or corrections separately';end if;
    select l.* into v_line from public.journal_lines l join public.journals j on j.id=l.journal_id where l.id=(v_row->>'line_id')::uuid and l.company_id=p_company and l.account_id=v_rec.account_id and j.state='posted' and j.posting_date between v_first and v_rec.ends_on;
    if not found or v_line.debit-v_line.credit<>v_amount then raise exception 'Statement amount must equal the selected company ledger line';end if;
    if v_line.id=any(v_lines) or exists(select 1 from public.bank_reconciliations r cross join lateral jsonb_array_elements(r.rows) x where r.company_id=p_company and r.account_id=v_rec.account_id and r.state='finalized' and x->>'line_id'=v_line.id::text) then raise exception 'Ledger line already matched';end if;
    v_lines:=array_append(v_lines,v_line.id);
   end loop;
   if v_rec.opening+v_sum<>v_rec.closing then raise exception 'Statement rows do not reconcile opening to closing balance';end if;
   select coalesce(sum(l.debit-l.credit),0) into v_unmatched from public.journal_lines l join public.journals j on j.id=l.journal_id where l.company_id=p_company and l.account_id=v_rec.account_id and j.state='posted' and j.posting_date between v_first and v_rec.ends_on and not(l.id=any(v_lines)) and not exists(select 1 from public.bank_reconciliations r cross join lateral jsonb_array_elements(r.rows) x where r.company_id=p_company and r.account_id=v_rec.account_id and r.state='finalized' and x->>'line_id'=l.id::text);
   if v_rec.closing+v_unmatched<>v_book then raise exception 'Adjusted statement does not match book balance; review backdated entries or opening balance';end if;
   update public.bank_reconciliations set state='finalized',finalized_by=auth.uid(),finalized_at=now(),book_closing=v_book,version=version+1 where id=v_id;
  end if;
 else raise exception 'Unknown launch command';end if;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'launch.'||v_action,v_id,jsonb_build_object('reference',p_command->>'reference','version',p_command->>'version'));
 insert into cane_private.launch_requests values(p_company,p_key,p_command,v_id);
 return v_id;
end; $$;
create function cane_private.launch_snapshot(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_profile jsonb;v_recs jsonb;v_lines jsonb;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Finance access required';end if;
 if (select count(*) from public.bank_reconciliations where company_id=p_company)>500 or (select count(*) from public.journal_lines where company_id=p_company)>10000 then raise exception 'Reconciliation snapshot limit exceeded; request paginated reporting';end if;
 select to_jsonb(p) into v_profile from public.company_profiles p where company_id=p_company;
 select coalesce(jsonb_agg(to_jsonb(r)||jsonb_build_object('opening',r.opening::text,'closing',r.closing::text,'book_closing',r.book_closing::text,'book_changed',r.state='finalized' and r.book_closing<>(select coalesce(sum(l.debit-l.credit),0) from public.journal_lines l join public.journals j on j.id=l.journal_id where l.company_id=p_company and l.account_id=r.account_id and j.state='posted' and j.posting_date<=r.ends_on)) order by r.ends_on,r.id),'[]') into v_recs from public.bank_reconciliations r where company_id=p_company;
 select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'account_id',l.account_id,'date',j.posting_date,'reference',j.reference,'description',j.description,'amount',(l.debit-l.credit)::text) order by j.posting_date,j.id,l.line_number),'[]') into v_lines from public.journal_lines l join public.journals j on j.id=l.journal_id where l.company_id=p_company and j.state='posted';
 return jsonb_build_object('profile',v_profile,'reconciliations',v_recs,'lines',v_lines);
end; $$;
create function public.launch_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language sql security invoker set search_path='' as $$select cane_private.launch_command(p_company,p_key,p_command)$$;
create function public.launch_snapshot(p_company uuid) returns jsonb language sql stable security invoker set search_path='' as $$select cane_private.launch_snapshot(p_company)$$;
revoke all on function cane_private.protect_reconciliation(),cane_private.launch_command(uuid,uuid,jsonb),cane_private.launch_snapshot(uuid),public.launch_command(uuid,uuid,jsonb),public.launch_snapshot(uuid) from public,anon,authenticated;
grant execute on function cane_private.launch_command(uuid,uuid,jsonb),cane_private.launch_snapshot(uuid),public.launch_command(uuid,uuid,jsonb),public.launch_snapshot(uuid) to authenticated;
-- Private evidence files. Upload reservation prevents arbitrary tenant paths.
create table public.receipt_attachments (
 id uuid primary key,company_id uuid not null references public.companies(id),event_id uuid not null,
 name text not null check(length(name) between 1 and 180),mime text not null check(mime in ('application/pdf','image/png','image/jpeg')),
 bytes integer not null check(bytes between 1 and 5242880),path text not null unique,
 state text not null default 'pending' check(state in ('pending','attached')),created_by uuid not null references auth.users(id),created_at timestamptz not null default now(),
 foreign key(company_id,event_id) references public.operation_events(company_id,id)
);
create index receipt_attachments_company_event on public.receipt_attachments(company_id,event_id);
create index receipt_attachments_actor on public.receipt_attachments(created_by);
alter table public.receipt_attachments enable row level security;
revoke all on public.receipt_attachments from public,anon,authenticated;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('caneflow-receipts','caneflow-receipts',false,5242880,array['application/pdf','image/png','image/jpeg']);
create function cane_private.can_access_receipt(p_path text,p_upload boolean) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.receipt_attachments a where a.path=p_path and (not p_upload or a.state='pending') and cane_private.has_role(a.company_id,array['administrator','accountant']));
$$;
revoke all on function cane_private.can_access_receipt(text,boolean) from public,anon;
grant execute on function cane_private.can_access_receipt(text,boolean) to authenticated;
create policy caneflow_receipt_read on storage.objects for select to authenticated using(bucket_id='caneflow-receipts' and cane_private.can_access_receipt(name,false));
create policy caneflow_receipt_insert on storage.objects for insert to authenticated with check(bucket_id='caneflow-receipts' and cane_private.can_access_receipt(name,true));
create function cane_private.attachment_command(p_company uuid,p_id uuid,p_event uuid,p_name text,p_mime text,p_bytes integer,p_finish boolean) returns uuid language plpgsql security definer set search_path='' as $$
declare a public.receipt_attachments;v_path text;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Finance access required';end if;
 perform 1 from public.companies where id=p_company for update;
 select * into a from public.receipt_attachments where id=p_id;
 if a.id is not null and a.company_id<>p_company then raise exception 'Attachment ID unavailable';end if;
 if p_finish then
  if a.id is null then raise exception 'Reserve attachment first';end if;
  if not exists(select 1 from storage.objects where bucket_id='caneflow-receipts' and name=a.path and (metadata->>'size')::bigint=a.bytes and metadata->>'mimetype'=a.mime) then raise exception 'Uploaded file metadata does not match reservation';end if;
  if a.state='attached' then return a.id;end if;
  update public.receipt_attachments set state='attached' where id=a.id;
 else
  if a.id is not null then
   if a.event_id is distinct from p_event or a.name is distinct from p_name or a.mime is distinct from p_mime or a.bytes is distinct from p_bytes then raise exception 'Attachment retry changed';end if;return a.id;
  end if;
  if p_id is null or not exists(select 1 from public.operation_events where company_id=p_company and id=p_event and kind in ('purchase','expense','payment')) then raise exception 'Company purchase, expense or payment required';end if;
  if (select count(*) from public.receipt_attachments where company_id=p_company and event_id=p_event)>=10 or (select count(*) from public.receipt_attachments where company_id=p_company)>=1000 then raise exception 'Attachment limit reached; review retention and storage usage';end if;
  if p_name ~ '[[:cntrl:]/\\]' then raise exception 'Use a plain filename';end if;
  v_path:=p_company::text||'/'||p_event::text||'/'||p_id::text||case p_mime when 'application/pdf' then '.pdf' when 'image/png' then '.png' when 'image/jpeg' then '.jpg' else '' end;
  insert into public.receipt_attachments(id,company_id,event_id,name,mime,bytes,path,created_by) values(p_id,p_company,p_event,p_name,p_mime,p_bytes,v_path,auth.uid());
 end if;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),case when p_finish then 'attachment.completed' else 'attachment.reserved' end,p_id,jsonb_build_object('event_id',coalesce(a.event_id,p_event)));
 return p_id;
end; $$;
create function cane_private.attachment_snapshot(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Finance access required';end if;
 return coalesce((select jsonb_agg(to_jsonb(a)-'company_id' order by created_at desc,id) from public.receipt_attachments a where company_id=p_company),'[]');
end; $$;
create function public.attachment_command(p_company uuid,p_id uuid,p_event uuid,p_name text,p_mime text,p_bytes integer,p_finish boolean) returns uuid language sql security invoker set search_path='' as $$select cane_private.attachment_command(p_company,p_id,p_event,p_name,p_mime,p_bytes,p_finish)$$;
create function public.attachment_snapshot(p_company uuid) returns jsonb language sql stable security invoker set search_path='' as $$select cane_private.attachment_snapshot(p_company)$$;
revoke all on function cane_private.attachment_command(uuid,uuid,uuid,text,text,integer,boolean),public.attachment_command(uuid,uuid,uuid,text,text,integer,boolean),cane_private.attachment_snapshot(uuid),public.attachment_snapshot(uuid) from public,anon,authenticated;
grant execute on function cane_private.attachment_command(uuid,uuid,uuid,text,text,integer,boolean),public.attachment_command(uuid,uuid,uuid,text,text,integer,boolean),cane_private.attachment_snapshot(uuid),public.attachment_snapshot(uuid) to authenticated;

create function cane_private.company_export(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_result jsonb:='{}';v_table text;v_rows jsonb;v_expr text;v_schema text;v_count bigint;
begin
 if not cane_private.has_role(p_company,array['administrator']) then raise exception 'Administrator required for company export';end if;
 foreach v_table in array array['companies','accounts','fiscal_periods','journals','journal_lines','customers','products','sales_settings','sales_invoices','sales_receipts','suppliers','stock_items','operation_settings','recipes','operation_events','stock_lots','company_profiles','bank_reconciliations','receipt_attachments','business_documents','audit_events','sales_requests','operation_requests','launch_requests','planning_requests'] loop
  v_schema:=case when v_table in ('sales_requests','operation_requests','launch_requests','planning_requests') then 'cane_private' else 'public' end;
  execute format('select count(*) from %I.%I where %I=$1',v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_count using p_company;
  if v_count>50000 then raise exception 'Company export table limit exceeded; use a managed database backup';end if;
  select 'to_jsonb(t)'||coalesce(string_agg(format(' || jsonb_build_object(%L,t.%I::text)',column_name,column_name),''),'') into v_expr from information_schema.columns where table_schema=v_schema and table_name=v_table and data_type='numeric';
  execute format('select coalesce(jsonb_agg(%s),''[]''::jsonb) from %I.%I t where %I=$1',v_expr,v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_rows using p_company;
  v_result:=v_result||jsonb_build_object(v_table,v_rows);
 end loop;
 return jsonb_build_object('format','caneflow-company-v1','company_id',p_company,'exported_at',now(),'tables',v_result);
end; $$;
create function public.company_export(p_company uuid) returns jsonb language sql stable security invoker set search_path='' as $$select cane_private.company_export(p_company)$$;
revoke all on function cane_private.company_export(uuid),public.company_export(uuid) from public,anon,authenticated;
grant execute on function cane_private.company_export(uuid),public.company_export(uuid) to authenticated;

alter table public.operation_events drop constraint operation_events_kind_check;
alter table public.operation_events add constraint operation_events_kind_check check(kind in ('purchase','expense','payment','opening','waste','production','sale','cost_allocation'));
create or replace function cane_private.stock_date(p_company uuid,p_date date) returns void language plpgsql set search_path='' as $$ begin
 if p_date is null or not isfinite(p_date) or p_date>current_date then raise exception 'Use an actual stock date, not a future date';end if;
 if exists(select 1 from public.operation_events e left join public.journals r on r.id=e.reversal_id and r.company_id=e.company_id where e.company_id=p_company and e.kind in ('purchase','opening','waste','production','sale','cost_allocation') and (e.date>p_date or r.posting_date>p_date)) then raise exception 'Stock entries must follow the latest stock movement date';end if;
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

-- Versioned planning documents; issue locks reviewed facts. No stock reservations or financial postings until conversion.
create table public.business_documents (
 id uuid primary key,company_id uuid not null references public.companies(id),kind text not null check(kind in ('quotation','purchase_order','production_order','budget')),
 reference text not null check(length(trim(reference)) between 1 and 80),date date not null check(isfinite(date)),valid_until date not null check(isfinite(valid_until) and valid_until>=date),
 party_id uuid,party_snapshot jsonb,recipe_id uuid,recipe_snapshot jsonb,quantity numeric(20,4),
 lines jsonb not null check(jsonb_typeof(lines)='array'),total numeric(20,4),notes text not null default '' check(length(notes)<=500),
 state text not null default 'draft' check(state in ('draft','issued','converted','cancelled')),version integer not null default 1,
 converted_id uuid,created_at timestamptz not null default now(),unique(company_id,reference),
 foreign key(company_id,recipe_id) references public.recipes(company_id,id)
);
create index business_documents_company_kind on public.business_documents(company_id,kind,date);
create table cane_private.planning_requests(company_id uuid not null references public.companies(id),key uuid not null,request jsonb not null,result uuid not null,primary key(company_id,key));
alter table public.business_documents enable row level security;alter table cane_private.planning_requests enable row level security;
revoke all on public.business_documents,cane_private.planning_requests from public,anon,authenticated;
create function cane_private.planning_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare v_id uuid:=(p_command->>'id')::uuid;v_kind text:=p_command->>'kind';v_action text:=p_command->>'action';d public.business_documents;old_req cane_private.planning_requests;
 v_date date;v_until date;v_party uuid;v_party_snapshot jsonb;v_recipe public.recipes;v_product public.products;v_item public.stock_items;
 v_line jsonb;v_lines jsonb:='[]';v_total numeric:=0;v_qty numeric;v_cost numeric;v_quantity numeric;v_seen uuid[]:='{}';v_result uuid;v_account public.accounts;v_command jsonb;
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
     v_cost:=v_product.price*(v_line->>'quantity')::numeric;
     v_lines:=v_lines||jsonb_build_array(jsonb_build_object('product_id',v_product.id,'name',v_product.name,'quantity',v_line->>'quantity','unit_price',v_product.price::text,'amount',v_cost::text));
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
  insert into public.business_documents(id,company_id,kind,reference,date,valid_until,party_id,party_snapshot,recipe_id,recipe_snapshot,quantity,lines,total,notes)
   values(v_id,p_company,v_kind,trim(p_command->>'reference'),v_date,v_until,v_party,v_party_snapshot,v_recipe.id,case when v_recipe.id is not null then to_jsonb(v_recipe)-'company_id' else null end,v_quantity,v_lines,v_total,coalesce(p_command->>'notes',''))
   on conflict(id) do update set reference=excluded.reference,date=excluded.date,valid_until=excluded.valid_until,party_id=excluded.party_id,party_snapshot=excluded.party_snapshot,recipe_id=excluded.recipe_id,recipe_snapshot=excluded.recipe_snapshot,quantity=excluded.quantity,lines=excluded.lines,total=excluded.total,notes=excluded.notes,version=business_documents.version+1;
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
   if exists(select 1 from jsonb_array_elements(d.lines) l left join public.products p on p.company_id=p_company and p.id=(l->>'product_id')::uuid where p.id is null or not p.active or p.price<>(l->>'unit_price')::numeric) then raise exception 'Quoted product or price changed; issue a reviewed replacement';end if;
   perform cane_private.sales_command(p_company,p_key,jsonb_build_object('action','draft','id',v_result,'version',0,'customer_id',d.party_id,'date',p_command->>'date','due_date',p_command->>'due_date','notes','Quotation '||d.reference,'lines',d.lines));
  elsif v_kind='purchase_order' then
   if jsonb_typeof(p_command->'lines') is distinct from 'array' or jsonb_array_length(p_command->'lines')<>jsonb_array_length(d.lines) then raise exception 'Receive every order line once; partial receiving is not supported';end if;
   for v_line in select value from jsonb_array_elements(p_command->'lines') loop
    if (select count(*) from jsonb_array_elements(p_command->'lines') x where x->>'item_id'=v_line->>'item_id')<>1 or not exists(select 1 from jsonb_array_elements(d.lines) x where x->>'item_id'=v_line->>'item_id' and (x->>'quantity')::numeric=(v_line->>'quantity')::numeric) then raise exception 'Received items and quantities must equal the full issued order';end if;
    if exists(select 1 from jsonb_array_elements(d.lines) x where x->>'item_id'=v_line->>'item_id' and (x->>'unit_cost')::numeric<>(v_line->>'unit_cost')::numeric) and length(trim(coalesce(p_command->>'notes','')))<3 then raise exception 'Explain actual purchase cost variance';end if;
   end loop;
   perform cane_private.operation_command(p_company,p_key,jsonb_build_object('action','purchase','id',v_result,'date',p_command->>'date','due_date',p_command->>'due_date','reference',p_command->>'reference','supplier_id',d.party_id,'notes','Purchase order '||d.reference||' '||coalesce(p_command->>'notes',''),'lines',p_command->'lines'));
  else
   if coalesce(p_command->>'output_quantity','')<>trunc(d.quantity)::text then raise exception 'Complete the planned quantity; split orders before issue if needed';end if;
   perform cane_private.operation_command(p_company,p_key,jsonb_build_object('action','production','id',v_result,'date',p_command->>'date','reference',p_command->>'reference','recipe_id',d.recipe_id,'recipe_version',(d.recipe_snapshot->>'version')::integer,'output_quantity',p_command->>'output_quantity','lot',p_command->>'lot','expiry',p_command->>'expiry','inputs',p_command->'inputs','notes',p_command->>'notes'));
  end if;
  update public.business_documents set state='converted',converted_id=v_result,version=version+1 where id=v_id;
 else raise exception 'Unknown planning action';end if;
 v_result:=coalesce(v_result,v_id);
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'planning.'||v_kind||'.'||v_action,v_id,jsonb_build_object('request_key',p_key,'result_id',v_result,'reason',p_command->>'reason'));
 insert into cane_private.planning_requests values(p_company,p_key,p_command,v_result);return v_result;
end; $$;
create function cane_private.planning_snapshot(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not cane_private.has_role(p_company,array['administrator','accountant','sales','production']) then raise exception 'Not authorized';end if;
 if(select count(*) from public.business_documents where company_id=p_company)>2000 then raise exception 'Planning limit reached; pagination required';end if;
 return coalesce((select jsonb_agg((to_jsonb(d)-array['company_id','total','quantity'])||jsonb_build_object('total',d.total::text,'quantity',d.quantity::text) order by d.date desc,d.id) from public.business_documents d where company_id=p_company and (cane_private.has_role(p_company,array['administrator','accountant']) or (d.kind='quotation' and cane_private.has_role(p_company,array['sales'])) or (d.kind='production_order' and cane_private.has_role(p_company,array['production'])))),'[]');
end; $$;
create function public.planning_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language sql security invoker set search_path='' as $$select cane_private.planning_command(p_company,p_key,p_command)$$;
create function public.planning_snapshot(p_company uuid) returns jsonb language sql stable security invoker set search_path='' as $$select cane_private.planning_snapshot(p_company)$$;
revoke all on function cane_private.planning_command(uuid,uuid,jsonb),public.planning_command(uuid,uuid,jsonb),cane_private.planning_snapshot(uuid),public.planning_snapshot(uuid) from public,anon,authenticated;
grant execute on function cane_private.planning_command(uuid,uuid,jsonb),public.planning_command(uuid,uuid,jsonb),cane_private.planning_snapshot(uuid),public.planning_snapshot(uuid) to authenticated;

create function cane_private.protect_business_document() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='DELETE' then raise exception 'Planning history cannot be deleted';end if;
 if new.company_id<>old.company_id or new.id<>old.id or new.kind<>old.kind then raise exception 'Document identity is immutable';end if;
 if old.state in ('converted','cancelled') then raise exception 'Closed planning history is immutable';end if;
 if old.state='issued' and (new.state not in ('converted','cancelled') or (to_jsonb(new)-array['state','version','converted_id'])<>(to_jsonb(old)-array['state','version','converted_id'])) then raise exception 'Issued document facts are immutable';end if;
 return new;
end; $$;
revoke all on function cane_private.protect_business_document() from public,anon,authenticated;
create trigger planning_history before update or delete on public.business_documents for each row execute function cane_private.protect_business_document();
alter table public.business_documents add constraint conversion_link_required check((state='converted')=(converted_id is not null));

create index business_documents_recipe on public.business_documents(company_id,recipe_id);
commit;
