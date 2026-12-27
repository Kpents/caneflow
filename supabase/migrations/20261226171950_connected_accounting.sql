begin;
alter table public.companies add column environment text not null default 'development'
  check (environment in ('development','production'));
alter table public.fiscal_periods add constraint finite_period_dates check(isfinite(starts_on) and isfinite(ends_on));

-- One consistent transaction snapshot. Amounts are always returned as strings.
create function cane_private.accounting_snapshot(p_company uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_accounts jsonb; v_journals jsonb; v_periods jsonb; v_audit jsonb;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Not authorized'; end if;
 if (select count(*) from public.journals where company_id=p_company)>2000 then
   raise exception 'This workspace exceeds the interactive ledger limit; use a reviewed paginated reporting service';
 end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'code',a.code,'name',a.name,'type',a.kind,'active',a.active) order by a.code),'[]')
 into v_accounts from public.accounts a where a.company_id=p_company;
 select coalesce(jsonb_agg(jsonb_build_object('id',j.id,'key',j.idempotency_key,'reference',j.reference,'date',j.posting_date,
   'description',j.description,'postedAt',j.posted_at,'reversalOf',j.reversal_of,
   'lines',(select jsonb_agg(jsonb_build_object('accountId',l.account_id,'debit',l.debit::text,'credit',l.credit::text) order by l.line_number)
     from public.journal_lines l where l.company_id=p_company and l.journal_id=j.id)) order by j.posting_date,j.posted_at,j.id),'[]')
 into v_journals from public.journals j where j.company_id=p_company and j.state='posted';
 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'start',p.starts_on,'end',p.ends_on,'locked',p.locked) order by p.starts_on),'[]')
 into v_periods from public.fiscal_periods p where p.company_id=p_company;
 select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'at',a.created_at,'action',a.action,
   'detail',a.detail::text,'actor',a.actor_id) order by a.created_at,a.id),'[]')
 into v_audit from (select * from public.audit_events where company_id=p_company order by created_at desc,id desc limit 200) a;
 return jsonb_build_object('accounts',v_accounts,'journals',v_journals,'periods',v_periods,'audit',v_audit);
end; $$;
create function public.accounting_snapshot(p_company uuid) returns jsonb
language sql stable security invoker set search_path='' as $$ select cane_private.accounting_snapshot(p_company); $$;

create function cane_private.create_account(p_company uuid,p_code text,p_name text,p_kind text)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_id uuid;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Not authorized'; end if;
 perform 1 from public.companies where id=p_company for update;
 insert into public.accounts(company_id,code,name,kind) values(p_company,trim(p_code),trim(p_name),p_kind) returning id into v_id;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail)
 values(p_company,auth.uid(),'account.created',v_id,jsonb_build_object('code',trim(p_code),'name',trim(p_name),'kind',p_kind));
 return v_id;
end; $$;
create function public.create_account(p_company uuid,p_code text,p_name text,p_kind text) returns uuid
language sql security invoker set search_path='' as $$ select cane_private.create_account(p_company,p_code,p_name,p_kind); $$;

create function cane_private.create_fiscal_period(p_company uuid,p_name text,p_start date,p_end date)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_id uuid;
begin
 if not cane_private.has_role(p_company,array['administrator']) then raise exception 'Not authorized'; end if;
 if p_name is null or length(trim(p_name)) not between 1 and 150 then raise exception 'Period name required (max 150 characters)'; end if;
 perform 1 from public.companies where id=p_company for update;
 insert into public.fiscal_periods(company_id,name,starts_on,ends_on) values(p_company,trim(p_name),p_start,p_end) returning id into v_id;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail)
 values(p_company,auth.uid(),'period.created',v_id,jsonb_build_object('name',trim(p_name),'start',p_start,'end',p_end));
 return v_id;
end; $$;
create function public.create_fiscal_period(p_company uuid,p_name text,p_start date,p_end date) returns uuid
language sql security invoker set search_path='' as $$ select cane_private.create_fiscal_period(p_company,p_name,p_start,p_end); $$;

revoke all on function cane_private.accounting_snapshot(uuid),cane_private.create_account(uuid,text,text,text),
 cane_private.create_fiscal_period(uuid,text,date,date),public.accounting_snapshot(uuid),public.create_account(uuid,text,text,text),
 public.create_fiscal_period(uuid,text,date,date) from public,anon;
grant execute on function cane_private.accounting_snapshot(uuid),cane_private.create_account(uuid,text,text,text),
 cane_private.create_fiscal_period(uuid,text,date,date),public.accounting_snapshot(uuid),public.create_account(uuid,text,text,text),
 public.create_fiscal_period(uuid,text,date,date) to authenticated;
commit;
