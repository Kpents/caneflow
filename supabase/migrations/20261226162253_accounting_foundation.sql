-- Phase 2 foundation. Apply only to a reviewed development project first.
-- auth.users/auth.uid() and roles authenticated/anon are provided by Supabase.
begin;
create schema if not exists cane_private;
revoke all on schema cane_private from public, anon;
grant usage on schema cane_private to authenticated;

create table public.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 200),
  currency text not null default 'GHS' check (currency = 'GHS'),
  created_at timestamptz not null default now()
);
create table public.memberships (
  company_id uuid not null references public.companies(id),
  user_id uuid not null references auth.users(id),
  role text not null check (role in ('administrator','accountant','sales','inventory','production')),
  primary key (company_id,user_id)
);
create index memberships_user_company on public.memberships(user_id,company_id);
create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  code text not null check (code ~ '^[0-9]{4,8}$'),
  name text not null check (length(trim(name)) between 1 and 150),
  kind text not null check (kind in ('Asset','Liability','Equity','Revenue','Expense')),
  active boolean not null default true,
  unique (company_id,id), unique(company_id,code)
);
create table public.fiscal_periods (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  name text not null,
  starts_on date not null,
  ends_on date not null,
  locked boolean not null default false,
  check (starts_on <= ends_on), unique(company_id,id)
);
create index fiscal_periods_company_dates on public.fiscal_periods(company_id,starts_on,ends_on);
create function cane_private.guard_period_range() returns trigger
language plpgsql set search_path = '' as $$
begin
 if tg_op='UPDATE' and new.company_id<>old.company_id then raise exception 'Cannot reassign a fiscal period'; end if;
 perform 1 from public.companies where id=new.company_id for update;
 if exists(select 1 from public.fiscal_periods p where p.company_id=new.company_id
    and p.id<>new.id and p.starts_on<=new.ends_on and p.ends_on>=new.starts_on) then
   raise exception 'Fiscal periods cannot overlap';
 end if;
 if tg_op='UPDATE' and old.locked and (new.starts_on<>old.starts_on or new.ends_on<>old.ends_on) then
   raise exception 'Cannot change the dates of a locked period';
 end if;
 if tg_op='UPDATE' and exists(select 1 from public.journals j where j.period_id=new.id
    and not (j.posting_date between new.starts_on and new.ends_on)) then
   raise exception 'Period dates must continue to include existing journals';
 end if;
 return new;
end; $$;
create trigger fiscal_period_range before insert or update of company_id,starts_on,ends_on on public.fiscal_periods
for each row execute function cane_private.guard_period_range();
create table public.journals (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  period_id uuid not null,
  idempotency_key uuid not null,
  reference text not null check (length(trim(reference)) between 1 and 80),
  posting_date date not null,
  description text not null check (length(trim(description)) between 1 and 500),
  state text not null default 'pending' check (state in ('pending','posted')),
  request jsonb not null,
  reversal_of uuid,
  posted_by uuid not null references auth.users(id),
  posted_at timestamptz not null default now(),
  unique(company_id,id), unique(company_id,idempotency_key), unique(company_id,reference),
  unique(company_id,reversal_of),
  foreign key(company_id,period_id) references public.fiscal_periods(company_id,id),
  foreign key(company_id,reversal_of) references public.journals(company_id,id)
);
create index journals_company_date on public.journals(company_id,posting_date,id);
create index journals_company_period on public.journals(company_id,period_id);
create table public.journal_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  journal_id uuid not null,
  account_id uuid not null,
  line_number integer not null,
  debit numeric(20,4) not null default 0,
  credit numeric(20,4) not null default 0,
  check ((debit > 0 and credit = 0) or (credit > 0 and debit = 0)),
  unique(journal_id,line_number),
  foreign key(company_id,journal_id) references public.journals(company_id,id),
  foreign key(company_id,account_id) references public.accounts(company_id,id)
);
create index journal_lines_company_journal on public.journal_lines(company_id,journal_id);
create index journal_lines_company_account on public.journal_lines(company_id,account_id);
create table public.audit_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  actor_id uuid not null references auth.users(id),
  action text not null,
  entity_id uuid not null,
  detail jsonb not null,
  created_at timestamptz not null default now()
);
create index audit_company_created on public.audit_events(company_id,created_at,id);

-- A non-exposed lookup avoids recursive membership policies. No JWT metadata roles.
create function cane_private.has_role(p_company uuid,p_roles text[])
returns boolean language sql stable security definer set search_path = '' as $$
 select auth.uid() is not null and exists (
   select 1 from public.memberships m
   where m.company_id=p_company and m.user_id=(select auth.uid()) and m.role=any(p_roles)
 );
$$;
revoke all on function cane_private.has_role(uuid,text[]) from public,anon;
grant execute on function cane_private.has_role(uuid,text[]) to authenticated;

alter table public.companies enable row level security;
alter table public.memberships enable row level security;
alter table public.accounts enable row level security;
alter table public.fiscal_periods enable row level security;
alter table public.journals enable row level security;
alter table public.journal_lines enable row level security;
alter table public.audit_events enable row level security;
create policy company_read on public.companies for select to authenticated
 using (cane_private.has_role(id,array['administrator','accountant','sales','inventory','production']));
create policy own_membership_read on public.memberships for select to authenticated
 using (user_id=(select auth.uid()));
create policy accounts_read on public.accounts for select to authenticated
 using (cane_private.has_role(company_id,array['administrator','accountant']));
create policy periods_read on public.fiscal_periods for select to authenticated
 using (cane_private.has_role(company_id,array['administrator','accountant']));
create policy journals_read on public.journals for select to authenticated
 using (state='posted' and cane_private.has_role(company_id,array['administrator','accountant']));
create policy lines_read on public.journal_lines for select to authenticated
 using (cane_private.has_role(company_id,array['administrator','accountant']));
create policy audit_read on public.audit_events for select to authenticated
 using (cane_private.has_role(company_id,array['administrator','accountant']));
revoke all on public.companies,public.memberships,public.accounts,public.fiscal_periods,
 public.journals,public.journal_lines,public.audit_events from anon,authenticated;
grant select on public.companies,public.memberships,public.accounts,public.fiscal_periods,
 public.journals,public.journal_lines,public.audit_events to authenticated;

-- Posted history remains immutable even for a mistaken privileged SQL update.
create function cane_private.protect_journal() returns trigger
language plpgsql set search_path = '' as $$
begin
 if old.state='posted' then raise exception 'Posted journals are immutable; use a reversal'; end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end; $$;
create trigger immutable_posted_journal before update or delete on public.journals
for each row execute function cane_private.protect_journal();
create function cane_private.protect_line() returns trigger
language plpgsql set search_path = '' as $$
declare v_id uuid;
begin
 if tg_op='INSERT' then v_id:=new.journal_id; else v_id:=old.journal_id; end if;
 if exists(select 1 from public.journals where id=v_id and state='posted') then
   raise exception 'Posted journal lines are immutable';
 end if;
 if tg_op='UPDATE' and new.journal_id<>old.journal_id then raise exception 'Cannot reparent a journal line'; end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end; $$;
create trigger immutable_posted_lines before insert or update or delete on public.journal_lines
for each row execute function cane_private.protect_line();
create function cane_private.protect_audit() returns trigger
language plpgsql set search_path = '' as $$
begin raise exception 'Audit history is immutable'; end; $$;
create trigger immutable_audit before update or delete on public.audit_events
for each row execute function cane_private.protect_audit();

-- Deferred check prevents a pending or unbalanced header from ever committing.
create function cane_private.check_journal() returns trigger
language plpgsql set search_path = '' as $$
declare v_id uuid; v_j public.journals%rowtype; v_debit numeric; v_credit numeric; v_count bigint;
begin
 if tg_table_name='journals' then
   if tg_op='DELETE' then v_id:=old.id; else v_id:=new.id; end if;
 else
   if tg_op='DELETE' then v_id:=old.journal_id; else v_id:=new.journal_id; end if;
 end if;
 select * into v_j from public.journals where id=v_id;
 if not found then return null; end if;
 select count(*),coalesce(sum(debit),0),coalesce(sum(credit),0)
 into v_count,v_debit,v_credit from public.journal_lines where journal_id=v_id;
 if v_j.state<>'posted' or v_count<2 or v_count>100 or v_debit<>v_credit then
   raise exception 'Journal must be posted with 2–100 balanced lines';
 end if;
 if not exists(select 1 from public.fiscal_periods p where p.id=v_j.period_id
    and p.company_id=v_j.company_id and v_j.posting_date between p.starts_on and p.ends_on) then
   raise exception 'Journal date is outside its fiscal period';
 end if;
 return null;
end; $$;
create constraint trigger balanced_journal_header after insert or update on public.journals
deferrable initially deferred for each row execute function cane_private.check_journal();
create constraint trigger balanced_journal_lines after insert or update or delete on public.journal_lines
deferrable initially deferred for each row execute function cane_private.check_journal();

-- All mutations lock the company row first: duplicate requests, posting and period
-- locking share one lock order. This favors correctness over per-company throughput.
create function cane_private.post_core(
 p_company uuid,p_key uuid,p_date date,p_reference text,p_description text,p_lines jsonb,p_reversal uuid default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_existing public.journals%rowtype; v_period public.fiscal_periods%rowtype;
 v_id uuid:=gen_random_uuid(); v_request jsonb; v_line jsonb; v_debit numeric; v_credit numeric;
 v_total_debit numeric:=0; v_total_credit numeric:=0; v_account uuid; v_n integer:=0;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Not authorized'; end if;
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
-- post_core is internal-only: callers cannot invent their own reversal relationship.
revoke all on function cane_private.post_core(uuid,uuid,date,text,text,jsonb,uuid) from public,anon,authenticated;

create function cane_private.post_journal(p_company uuid,p_key uuid,p_date date,p_reference text,p_description text,p_lines jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
begin return cane_private.post_core(p_company,p_key,p_date,p_reference,p_description,p_lines,null); end; $$;
create function public.post_journal(p_company uuid,p_key uuid,p_date date,p_reference text,p_description text,p_lines jsonb)
returns uuid language sql security invoker set search_path = '' as $$
 select cane_private.post_journal(p_company,p_key,p_date,p_reference,p_description,p_lines);
$$;

create function cane_private.reverse_journal(p_company uuid,p_journal uuid,p_key uuid,p_date date,p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_original public.journals%rowtype; v_lines jsonb;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Not authorized'; end if;
 perform 1 from public.companies where id=p_company for update;
 if p_reason is null or length(trim(p_reason)) not between 1 and 400 then raise exception 'A reversal reason is required (max 400 characters)'; end if;
 select * into v_original from public.journals where company_id=p_company and id=p_journal and state='posted' and reversal_of is null;
 if not found then raise exception 'Original journal not found or is a reversal'; end if;
 select jsonb_agg(jsonb_build_object('account_id',account_id,'debit',credit::text,'credit',debit::text) order by line_number)
 into v_lines from public.journal_lines where company_id=p_company and journal_id=p_journal;
 return cane_private.post_core(p_company,p_key,p_date,'REV-'||p_journal::text,'Reversal: '||p_reason,v_lines,p_journal);
end; $$;
create function public.reverse_journal(p_company uuid,p_journal uuid,p_key uuid,p_date date,p_reason text)
returns uuid language sql security invoker set search_path = '' as $$
 select cane_private.reverse_journal(p_company,p_journal,p_key,p_date,p_reason);
$$;

create function cane_private.set_period_lock(p_company uuid,p_period uuid,p_locked boolean,p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_old boolean;
begin
 if p_locked is null then raise exception 'Lock status is required'; end if;
 if not cane_private.has_role(p_company,case when p_locked then array['administrator','accountant'] else array['administrator'] end) then
   raise exception 'Not authorized to change this period';
 end if;
 if p_reason is null or length(trim(p_reason)) not between 1 and 500 then raise exception 'A reason is required (max 500 characters)'; end if;
 perform 1 from public.companies where id=p_company for update;
 select locked into v_old from public.fiscal_periods where id=p_period and company_id=p_company for update;
 if not found then raise exception 'Fiscal period not found'; end if;
 if v_old=p_locked then return; end if;
 update public.fiscal_periods set locked=p_locked where id=p_period and company_id=p_company;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail)
 values(p_company,auth.uid(),case when p_locked then 'period.locked' else 'period.reopened' end,p_period,jsonb_build_object('reason',p_reason));
end; $$;
create function public.set_period_lock(p_company uuid,p_period uuid,p_locked boolean,p_reason text)
returns void language sql security invoker set search_path = '' as $$
 select cane_private.set_period_lock(p_company,p_period,p_locked,p_reason);
$$;

-- Safe read models: invoker permissions preserve RLS; decimals remain strings.
create view public.ledger_lines with (security_invoker=true) as
select l.id,l.company_id,l.journal_id,l.account_id,l.line_number,l.debit::text as debit,l.credit::text as credit,
 j.posting_date,j.reference,j.description,j.reversal_of,a.code,a.name as account_name
from public.journal_lines l join public.journals j on j.id=l.journal_id and j.company_id=l.company_id
join public.accounts a on a.id=l.account_id and a.company_id=l.company_id where j.state='posted';
create view public.trial_balance with (security_invoker=true) as
select a.company_id,a.id as account_id,a.code,a.name,a.kind,
 coalesce(sum(l.debit),0)::text as debit,coalesce(sum(l.credit),0)::text as credit,
 (coalesce(sum(l.debit),0)-coalesce(sum(l.credit),0))::text as balance
from public.accounts a left join public.ledger_lines v on v.account_id=a.id and v.company_id=a.company_id
left join public.journal_lines l on l.id=v.id
group by a.company_id,a.id,a.code,a.name,a.kind;
revoke all on public.ledger_lines,public.trial_balance from public,anon,authenticated;
grant select on public.ledger_lines,public.trial_balance to authenticated;

-- Explicit grants. Trigger functions have no callable public API.
revoke all on all functions in schema cane_private from public,anon;
revoke all on function public.post_journal(uuid,uuid,date,text,text,jsonb),
 public.reverse_journal(uuid,uuid,uuid,date,text),public.set_period_lock(uuid,uuid,boolean,text) from public,anon;
grant execute on function cane_private.post_journal(uuid,uuid,date,text,text,jsonb),
 cane_private.reverse_journal(uuid,uuid,uuid,date,text),cane_private.set_period_lock(uuid,uuid,boolean,text) to authenticated;
grant execute on function public.post_journal(uuid,uuid,date,text,text,jsonb),
 public.reverse_journal(uuid,uuid,uuid,date,text),public.set_period_lock(uuid,uuid,boolean,text) to authenticated;
commit;
