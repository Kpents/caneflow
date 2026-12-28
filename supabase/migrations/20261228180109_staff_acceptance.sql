begin;
create table public.acceptance_runs(id uuid primary key,company_id uuid not null references public.companies(id),title text not null check(length(trim(title)) between 3 and 150),build text not null check(length(build) between 3 and 200),test_from date not null check(isfinite(test_from)),checklist_version integer not null check(checklist_version=1),checklist jsonb not null,state text not null default 'open' check(state in ('open','accepted','rejected')),version integer not null default 1,created_by uuid not null references auth.users(id),created_at timestamptz not null default now(),closed_by uuid references auth.users(id),closed_at timestamptz,close_note text,signoff_checks jsonb,unique(company_id,id));
create index acceptance_runs_creator on public.acceptance_runs(created_by);create index acceptance_runs_closer on public.acceptance_runs(closed_by);
create table public.acceptance_results(id uuid primary key,company_id uuid not null,run_id uuid not null,case_key text not null,attempt integer not null check(attempt>0),outcome text not null check(outcome in ('passed','failed','blocked')),tester_id uuid not null references auth.users(id),tester_role text not null check(tester_role in ('administrator','accountant','sales','inventory','production')),device_kind text not null check(device_kind in ('desktop','mobile')),device text not null check(length(trim(device)) between 3 and 150),build text not null,notes text not null check(length(trim(notes)) between 20 and 2000),evidence_id uuid,evidence jsonb not null,created_at timestamptz not null default now(),unique(company_id,id),unique(run_id,case_key,attempt),foreign key(company_id,run_id) references public.acceptance_runs(company_id,id));
create index acceptance_results_run on public.acceptance_results(company_id,run_id);create index acceptance_results_tester on public.acceptance_results(tester_id);
create table public.acceptance_issues(id uuid primary key,company_id uuid not null,run_id uuid not null,case_key text not null,title text not null check(length(trim(title)) between 3 and 150),detail text not null check(length(trim(detail)) between 10 and 2000),severity text not null check(severity in ('blocker','major','minor')),status text not null default 'open' check(status in ('open','resolved')),version integer not null default 1,reporter_id uuid not null references auth.users(id),created_at timestamptz not null default now(),resolution text not null default '',retest_after_attempt integer not null default 0,resolved_by uuid references auth.users(id),updated_at timestamptz not null default now(),unique(company_id,id),foreign key(company_id,run_id) references public.acceptance_runs(company_id,id));
create index acceptance_issues_run on public.acceptance_issues(company_id,run_id);create index acceptance_issues_reporter on public.acceptance_issues(reporter_id);create index acceptance_issues_resolver on public.acceptance_issues(resolved_by);
create table cane_private.acceptance_requests(company_id uuid not null references public.companies(id),key uuid not null,request jsonb not null,result uuid not null,primary key(company_id,key));
alter table public.acceptance_runs enable row level security;alter table public.acceptance_results enable row level security;alter table public.acceptance_issues enable row level security;alter table cane_private.acceptance_requests enable row level security;
revoke all on public.acceptance_runs,public.acceptance_results,public.acceptance_issues,cane_private.acceptance_requests from public,anon,authenticated;
create function cane_private.protect_acceptance() returns trigger language plpgsql set search_path='' as $$begin
 if tg_op='UPDATE' then
  if tg_table_name='acceptance_runs' then
   if old.state='open' and new.state in ('accepted','rejected') and (to_jsonb(old)-array['state','version','closed_by','closed_at','close_note','signoff_checks'])=(to_jsonb(new)-array['state','version','closed_by','closed_at','close_note','signoff_checks']) and new.version=old.version+1 then return new;end if;
  elsif tg_table_name='acceptance_issues' then
   if (to_jsonb(old)-array['status','version','resolution','retest_after_attempt','resolved_by','updated_at'])=(to_jsonb(new)-array['status','version','resolution','retest_after_attempt','resolved_by','updated_at']) and new.version=old.version+1 then return new;end if;
  end if;
 end if;
 raise exception 'Acceptance facts are immutable; record a new attempt or run';end$$;
create trigger acceptance_runs_history before update or delete on public.acceptance_runs for each row execute function cane_private.protect_acceptance();
create trigger acceptance_results_history before update or delete on public.acceptance_results for each row execute function cane_private.protect_acceptance();
create trigger acceptance_issues_history before update or delete on public.acceptance_issues for each row execute function cane_private.protect_acceptance();

create function cane_private.acceptance_catalog() returns jsonb language sql immutable set search_path='' as $$select '[{"key":"setup","title":"Review staff-maintained setup","role":"administrator","kind":"setup","view":"data_setup","steps":"Review active products/prices, real contacts, item units, usable recipes, mappings and fiscal periods. Confirm directory records are separate from sign-in access.","expected":"Reviewed setup is present; no invented costs, tax rates or opening balances."},{"key":"receive","title":"Receive stock and supplier bill","role":"accountant","kind":"purchase","view":"purchases","steps":"Record an approved receipt/bill with actual quantities, unit costs, batch and expiry. Retain its reference and verify stock and payable.","expected":"One bill/receipt, correct lot and payable; retry/reload causes no duplicate."},{"key":"produce","title":"Produce a traced batch","role":"production","kind":"production","view":"production","steps":"Use the reviewed recipe and actual input quantities. Record output lot, expiry and variance reason. Check historical recipe performance and cost restrictions.","expected":"Actual FEFO input trace links to the selected receipt; output and recipe revision are retained; costs are restricted."},{"key":"stock","title":"Verify finished stock","role":"inventory","kind":"lot","view":"inventory","steps":"Compare the produced lot and remaining bottles with the physical/test stock count. Review expiry/low-stock attention without finance access.","expected":"The selected finished lot belongs to the selected production batch and quantities agree."},{"key":"sell","title":"Sell from the produced lot","role":"sales","kind":"invoice","view":"sales","steps":"Record the approved development invoice/POS sale for the produced stock. Review product, quantity, price, reference and printed development label.","expected":"Posted invoice has one stock/COGS event and consumes the selected produced lot; no tax-invoice claim."},{"key":"collect","title":"Verify received payment","role":"sales","kind":"receipt","view":"sales","steps":"Verify a payment already received against the selected invoice. Check method/reference, exact balance and duplicate retry behavior. No external charge is initiated.","expected":"Unreversed receipt belongs to the selected invoice; partial/exact collection is reflected correctly."},{"key":"reconcile","title":"Reconcile the collected payment","role":"accountant","kind":"statement","view":"reconciliation","steps":"Match the receipt ledger line to the approved statement, review opening/closing, then finalize.","expected":"Finalized statement includes the selected receipt, matches its amount and has no later book drift."},{"key":"reports","title":"Reconcile ledger controls","role":"accountant","kind":"controls","view":"reports","steps":"Review the financial reports and exact stock/AR/AP controls after the complete cycle and any correction. Explain any discrepancy before reporting a pass.","expected":"Posted journals balance; inventory, receivables and payables agree with their ledger controls."},{"key":"correct","title":"Exercise a controlled correction","role":"accountant","kind":"reversal","view":"accounting","steps":"Use a separate approved test transaction to exercise its supported reversal/credit correction. Verify original facts remain and the linked inverse journal is retained.","expected":"A posted linked reversal exists; the selected acceptance-cycle records remain valid."},{"key":"access_sales","title":"Check sales access boundaries","role":"sales","kind":"observation","view":"sales","steps":"Using the sales account, try a finance-only report/setup URL and a prohibited posting action. Record the observed denial. Confirm customer/invoice/POS access still works.","expected":"Finance data and unrestricted posting are denied without breaking permitted sales work."},{"key":"access_production","title":"Check production access boundaries","role":"production","kind":"observation","view":"production","steps":"Using the production account, try finance/purchasing/setup routes. Record the observed denial and verify batch work remains usable without supplier costs.","expected":"Finance controls and supplier/batch costs are restricted; permitted production work remains usable."},{"key":"access_inventory","title":"Check inventory access boundaries","role":"inventory","kind":"observation","view":"inventory","steps":"Using the inventory account, try finance, sales posting and production posting routes. Record the denial and verify stock/expiry viewing.","expected":"Only permitted stock viewing/setup work is available; protected posting and finance data are denied."}]'::jsonb$$;
create function cane_private.acceptance_balance(c uuid,a uuid) returns numeric language sql stable security definer set search_path='' as $$select coalesce(sum(l.debit-l.credit),0) from public.journal_lines l join public.journals j on j.id=l.journal_id and j.company_id=l.company_id where l.company_id=c and l.account_id=a and j.state='posted'$$;
create function cane_private.acceptance_evidence(c uuid,k text,e uuid,since date) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare role_name text;spec jsonb;v jsonb;ev public.operation_events;i public.sales_invoices;r public.sales_receipts;lot public.stock_lots;rec public.bank_reconciliations;j public.journals;sm public.sales_settings;om public.operation_settings;ar numeric;ap numeric;stock numeric;bad integer;ready boolean;checks jsonb;
begin
 select role into role_name from public.memberships where company_id=c and user_id=auth.uid();select value into spec from jsonb_array_elements(cane_private.acceptance_catalog()) where value->>'key'=k;
 if role_name is null or spec is null then raise exception 'Not authorized';end if;
 if spec->>'kind'='observation' then return jsonb_build_object('kind','observation','valid',true,'reported',true);end if;
 if k='setup' then
  select exists(select 1 from public.products where company_id=c and active) and exists(select 1 from public.customers where company_id=c and active) and exists(select 1 from public.suppliers where company_id=c and active) and exists(select 1 from public.sales_settings where company_id=c) and exists(select 1 from public.operation_settings where company_id=c) and exists(select 1 from public.fiscal_periods where company_id=c and not locked) and exists(select 1 from public.recipes rr join public.stock_items si on si.company_id=rr.company_id and si.id=rr.output_item join public.products p on p.company_id=si.company_id and p.id=si.product_id where rr.company_id=c and rr.active and si.active and p.active and not exists(select 1 from jsonb_array_elements(rr.inputs) x where not exists(select 1 from public.stock_items where company_id=c and id=(x->>'item_id')::uuid and active))) into ready;
  return jsonb_build_object('kind','setup','valid',ready,'reason',case when ready then 'Setup present; human review still required' else 'Active products, contacts, usable recipe, mappings or open periods are missing' end);
 elsif k='reports' then
  select * into sm from public.sales_settings where company_id=c;select * into om from public.operation_settings where company_id=c;
  if sm.company_id is null or om.company_id is null then return jsonb_build_object('kind','controls','valid',false,'reason','Sales and stock mappings required');end if;
  select coalesce(sum(total),0) into ar from public.sales_invoices where company_id=c and state='posted';
  ar:=ar-coalesce((select sum(x.amount) from public.sales_receipts x join public.sales_invoices y on y.company_id=x.company_id and y.id=x.invoice_id where x.company_id=c and y.state='posted' and x.reversal_id is null),0)-coalesce((select sum(x.amount) from public.sales_credit_notes x join public.sales_invoices y on y.company_id=x.company_id and y.id=x.invoice_id where x.company_id=c and y.state='posted' and x.reversal_id is null),0)-cane_private.acceptance_balance(c,sm.receivable);
  select coalesce(sum(amount),0) into ap from public.operation_events where company_id=c and kind in ('purchase','expense') and reversal_id is null;
  ap:=ap-coalesce((select sum(x.amount) from public.operation_events x join public.operation_events y on y.company_id=x.company_id and y.id=x.document_id where x.company_id=c and x.kind='payment' and x.reversal_id is null and y.kind in ('purchase','expense') and y.reversal_id is null),0)+cane_private.acceptance_balance(c,om.payable);
  stock:=coalesce((select sum(remaining_value) from public.stock_lots where company_id=c),0)-cane_private.acceptance_balance(c,om.raw)-cane_private.acceptance_balance(c,om.packaging)-cane_private.acceptance_balance(c,om.finished);
  select count(*) into bad from (select jj.id from public.journals jj join public.journal_lines ll on ll.company_id=jj.company_id and ll.journal_id=jj.id where jj.company_id=c and jj.state='posted' group by jj.id having sum(ll.debit)<>sum(ll.credit)) q;
  ready:=ar=0 and ap=0 and stock=0 and bad=0 and exists(select 1 from public.journals where company_id=c and state='posted');
  return jsonb_build_object('kind','controls','valid',ready,'receivables_difference',ar::text,'payables_difference',ap::text,'stock_difference',stock::text,'unbalanced_journals',bad);
 elsif k in ('receive','produce') then
  select * into ev from public.operation_events where company_id=c and id=e and kind=case when k='receive' then 'purchase' else 'production' end and date>=since;
  if not found then raise exception 'Choose a company source within the test window';end if;
  return jsonb_build_object('kind',spec->>'kind','id',ev.id,'reference',ev.reference,'valid',ev.reversal_id is null and ev.date<=current_date,'reversed',ev.reversal_id is not null);
 elsif k='stock' then
  select l.* into lot from public.stock_lots l join public.stock_items si on si.company_id=l.company_id and si.id=l.item_id join public.operation_events oe on oe.company_id=l.company_id and oe.id=l.event_id where l.company_id=c and l.id=e and si.kind='finished' and oe.kind='production' and l.received_on>=since;
  if not found then raise exception 'Choose a company produced finished lot within the test window';end if;
  return jsonb_build_object('kind','lot','id',lot.id,'reference',lot.code,'event_id',lot.event_id,'valid',lot.received_on<=current_date and (lot.expires_on is null or lot.expires_on>=current_date) and lot.quantity>0 and not exists(select 1 from public.operation_events where company_id=c and id=lot.event_id and reversal_id is not null));
 elsif k='sell' then
  select * into i from public.sales_invoices where company_id=c and id=e and invoice_date>=since;if not found then raise exception 'Choose a company invoice within the test window';end if;
  ready:=i.state='posted' and exists(select 1 from public.operation_events where company_id=c and document_id=i.id and kind='sale' and reversal_id is null);
  return jsonb_build_object('kind','invoice','id',i.id,'reference',coalesce(i.number,'Draft'),'valid',ready,'state',i.state,'version',i.version);
 elsif k='collect' then
  select * into r from public.sales_receipts where company_id=c and id=e and receipt_date>=since;if not found then raise exception 'Choose a company receipt within the test window';end if;
  return jsonb_build_object('kind','receipt','id',r.id,'invoice_id',r.invoice_id,'journal_id',r.journal_id,'reference',r.reference,'valid',r.reversal_id is null and exists(select 1 from public.sales_invoices where company_id=c and id=r.invoice_id and state='posted'));
 elsif k='reconcile' then
  select * into rec from public.bank_reconciliations where company_id=c and id=e and ends_on>=since;if not found then raise exception 'Choose a company statement within the test window';end if;
  ready:=rec.state='finalized' and rec.ends_on<=current_date and rec.book_closing=cane_private.acceptance_balance(c,rec.account_id)-(select coalesce(sum(l.debit-l.credit),0) from public.journal_lines l join public.journals jj on jj.company_id=l.company_id and jj.id=l.journal_id where l.company_id=c and l.account_id=rec.account_id and jj.state='posted' and jj.posting_date>rec.ends_on);
  return jsonb_build_object('kind','statement','id',rec.id,'reference',rec.reference,'valid',coalesce(ready,false),'state',rec.state,'version',rec.version);
 elsif k='correct' then
  select * into j from public.journals where company_id=c and id=e and reversal_of is not null and posting_date>=since;if not found then raise exception 'Choose a company reversal within the test window';end if;
  return jsonb_build_object('kind','reversal','id',j.id,'reference',j.reference,'original_id',j.reversal_of,'valid',j.state='posted' and j.posting_date<=current_date);
 end if;
 raise exception 'Unknown acceptance case';end$$;
create function cane_private.acceptance_gate(c uuid,rid uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare run public.acceptance_runs;spec jsonb;res public.acceptance_results;ev jsonb;problems jsonb:='[]';selected jsonb:='{}';covered integer:=0;devices text[]:='{}';major integer;minor integer;production_id uuid;lot_id uuid;v_invoice_id uuid;receipt_id uuid;statement_id uuid;purchase_id uuid;
begin
 if not cane_private.has_role(c,array['administrator','accountant','sales','inventory','production']) then raise exception 'Not authorized';end if;
 select * into run from public.acceptance_runs where company_id=c and id=rid;if not found then raise exception 'Company acceptance run required';end if;
 for spec in select value from jsonb_array_elements(run.checklist) loop
  select * into res from public.acceptance_results where company_id=c and run_id=rid and case_key=spec->>'key' order by attempt desc limit 1;
  if not found or res.outcome<>'passed' then problems:=problems||jsonb_build_array((spec->>'title')||': latest staff result must pass');continue;end if;
  if res.tester_role<>spec->>'role' or not exists(select 1 from public.memberships where company_id=c and user_id=res.tester_id and role=res.tester_role) then problems:=problems||jsonb_build_array((spec->>'title')||': required current staff role must test; administrator proxy is rehearsal');continue;end if;
  if exists(select 1 from public.acceptance_issues where company_id=c and run_id=rid and case_key=spec->>'key' and status='resolved' and retest_after_attempt>=res.attempt) then problems:=problems||jsonb_build_array((spec->>'title')||': record a fresh retest after issue resolution');continue;end if;
  if res.build<>run.build then problems:=problems||jsonb_build_array((spec->>'title')||': app build differs');continue;end if;
  begin ev:=cane_private.acceptance_evidence(c,spec->>'key',res.evidence_id,run.test_from);exception when others then problems:=problems||jsonb_build_array((spec->>'title')||': source is unavailable or outside the test window');continue;end;
  if ev->>'valid' is distinct from 'true' then problems:=problems||jsonb_build_array((spec->>'title')||': current source/control check does not pass');continue;end if;
  covered:=covered+1;devices:=array_append(devices,res.device_kind);selected:=selected||jsonb_build_object(spec->>'key',res.evidence_id);
 end loop;
 if not ('desktop'=any(devices) and 'mobile'=any(devices)) then problems:=problems||jsonb_build_array('Record required-role passing results on at least one desktop and one mobile device');end if;
 purchase_id:=(selected->>'receive')::uuid;production_id:=(selected->>'produce')::uuid;lot_id:=(selected->>'stock')::uuid;v_invoice_id:=(selected->>'sell')::uuid;receipt_id:=(selected->>'collect')::uuid;statement_id:=(selected->>'reconcile')::uuid;
 if purchase_id is not null and production_id is not null and not exists(select 1 from public.operation_events e cross join lateral jsonb_array_elements(coalesce(e.detail->'consumed','[]')) x join public.stock_lots l on l.company_id=e.company_id and l.id=(x->>'lot_id')::uuid where e.company_id=c and e.id=production_id and l.event_id=purchase_id) then problems:=problems||jsonb_build_array('Selected production must consume a lot from the selected received stock bill');end if;
 if production_id is not null and lot_id is not null and not exists(select 1 from public.stock_lots where company_id=c and id=lot_id and event_id=production_id) then problems:=problems||jsonb_build_array('Selected finished lot must belong to the selected production batch');end if;
 if v_invoice_id is not null and lot_id is not null and not exists(select 1 from public.operation_events e cross join lateral jsonb_array_elements(coalesce(e.detail->'consumed','[]')) x where e.company_id=c and e.document_id=v_invoice_id and e.kind='sale' and e.reversal_id is null and x->>'lot_id'=lot_id::text) then problems:=problems||jsonb_build_array('Selected invoice must consume the selected produced lot');end if;
 if receipt_id is not null and v_invoice_id is not null and not exists(select 1 from public.sales_receipts sr where sr.company_id=c and sr.id=receipt_id and sr.invoice_id=v_invoice_id) then problems:=problems||jsonb_build_array('Selected receipt must belong to the selected invoice');end if;
 if statement_id is not null and receipt_id is not null and not exists(select 1 from public.bank_reconciliations b cross join lateral jsonb_array_elements(b.rows) x join public.journal_lines l on l.company_id=b.company_id and l.id::text=x->>'line_id' join public.sales_receipts rr on rr.company_id=l.company_id and rr.journal_id=l.journal_id where b.company_id=c and b.id=statement_id and rr.id=receipt_id) then problems:=problems||jsonb_build_array('Selected finalized statement must match the selected receipt ledger line');end if;
 select count(*) filter(where severity in ('blocker','major')),count(*) filter(where severity='minor') into major,minor from public.acceptance_issues where company_id=c and run_id=rid and status='open';
 if major>0 then problems:=problems||jsonb_build_array('Resolve all open blocker/major issues and retest the affected cases');end if;
 return jsonb_build_object('ready',jsonb_array_length(problems)=0,'blockers',problems,'covered',covered,'total',jsonb_array_length(run.checklist),'devices',to_jsonb(devices),'open_major',major,'open_minor',minor);
end$$;
create function cane_private.acceptance_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare op text:=p_command->>'action';v_id uuid:=(p_command->>'id')::uuid;rid uuid:=(p_command->>'run_id')::uuid;role_name text;run public.acceptance_runs;spec jsonb;req cane_private.acceptance_requests;issue public.acceptance_issues;ev jsonb;gate jsonb;allowed text[];v_attempt integer;source uuid:=nullif(p_command->>'evidence_id','')::uuid;testdate date;
begin
 select role into role_name from public.memberships where company_id=p_company and user_id=auth.uid();if role_name is null then raise exception 'Not authorized';end if;
 if op in ('create','close') and role_name<>'administrator' then raise exception 'Administrator required';end if;
 if op='issue_update' and role_name not in ('administrator','accountant') then raise exception 'Finance reviewer required to resolve/reopen issues';end if;
 if p_key is null or v_id is null or op is null or octet_length(p_command::text)>30000 then raise exception 'Invalid acceptance command';end if;
 allowed:=array['action','id','run_id'];
 if op='create' then allowed:=allowed||array['title','build','test_from'];
 elsif op='result' then allowed:=allowed||array['case_key','outcome','device_kind','device','build','notes','evidence_id'];
 elsif op='issue_open' then allowed:=allowed||array['case_key','title','detail','severity'];
 elsif op='issue_update' then allowed:=allowed||array['version','status','resolution'];
 elsif op='close' then allowed:=allowed||array['version','decision','notes','minor_note'];else raise exception 'Unknown acceptance action';end if;
 if exists(select 1 from jsonb_object_keys(p_command) k where not(k=any(allowed))) then raise exception 'Unexpected acceptance field';end if;
 perform 1 from public.companies where id=p_company for update;
 if op<>'create' then
  select * into run from public.acceptance_runs where company_id=p_company and id=rid;if not found then raise exception 'Company acceptance run required';end if;
  if op in ('result','issue_open') then
   select value into spec from jsonb_array_elements(run.checklist) where value->>'key'=p_command->>'case_key';
   if spec is null or (role_name not in ('administrator','accountant') and role_name<>spec->>'role') or (op='result' and role_name<>'administrator' and role_name<>spec->>'role') then raise exception 'Required staff role or administrator rehearsal access required';end if;
  end if;
 end if;
 select * into req from cane_private.acceptance_requests where company_id=p_company and key=p_key;if found then if req.request<>p_command then raise exception 'Acceptance retry key conflicts';end if;return req.result;end if;
 if (select count(*) from cane_private.acceptance_requests where company_id=p_company)>=40000 then raise exception 'Acceptance request limit reached; managed reporting required';end if;
 if op='create' then
  if (select count(*) from public.acceptance_runs where company_id=p_company)>=50 then raise exception 'Acceptance run limit reached; pagination required';end if;
  testdate:=(p_command->>'test_from')::date;if testdate is null or not isfinite(testdate) or testdate>current_date then raise exception 'Use an actual test-window start date';end if;
  insert into public.acceptance_runs(id,company_id,title,build,test_from,checklist_version,checklist,created_by) values(v_id,p_company,trim(p_command->>'title'),trim(p_command->>'build'),testdate,1,cane_private.acceptance_catalog(),auth.uid());
 else
  if run.state<>'open' then raise exception 'Acceptance run is closed; create a new run for retesting';end if;
  if op='result' then
   if (select count(*) from public.acceptance_results where company_id=p_company and run_id=rid)>=500 then raise exception 'Run attempt limit reached; create a new run';end if;
   if p_command->>'build' is distinct from run.build then raise exception 'App build changed; start a run for the current build before recording results';end if;
   if spec->>'kind' in ('setup','controls','observation') or source is not null then ev:=cane_private.acceptance_evidence(p_company,spec->>'key',source,run.test_from);else ev:=jsonb_build_object('kind',spec->>'kind','valid',false,'reason','No linked source supplied');end if;
   if p_command->>'outcome'='passed' and ev->>'valid' is distinct from 'true' then raise exception 'A current valid source/control snapshot is required for a pass';end if;
   select coalesce(max(attempt),0)+1 into v_attempt from public.acceptance_results where company_id=p_company and run_id=rid and case_key=spec->>'key';
   insert into public.acceptance_results(id,company_id,run_id,case_key,attempt,outcome,tester_id,tester_role,device_kind,device,build,notes,evidence_id,evidence) values(v_id,p_company,rid,spec->>'key',v_attempt,p_command->>'outcome',auth.uid(),role_name,p_command->>'device_kind',trim(p_command->>'device'),run.build,trim(p_command->>'notes'),source,ev);
  elsif op='issue_open' then
   if (select count(*) from public.acceptance_issues where company_id=p_company and run_id=rid)>=100 then raise exception 'Run issue limit reached; create a new run';end if;
   insert into public.acceptance_issues(id,company_id,run_id,case_key,title,detail,severity,reporter_id) values(v_id,p_company,rid,spec->>'key',trim(p_command->>'title'),trim(p_command->>'detail'),p_command->>'severity',auth.uid());
  elsif op='issue_update' then
   select * into issue from public.acceptance_issues where company_id=p_company and run_id=rid and id=v_id;
   if not found or issue.version is distinct from (p_command->>'version')::integer then raise exception 'Issue changed; reload';end if;
   if p_command->>'status' not in ('open','resolved') or length(trim(coalesce(p_command->>'resolution',''))) not between 10 and 2000 then raise exception 'Explain the issue resolution/reopen (10–2000 characters)';end if;
   update public.acceptance_issues set status=p_command->>'status',resolution=trim(p_command->>'resolution'),retest_after_attempt=(select coalesce(max(attempt),0) from public.acceptance_results where company_id=p_company and run_id=rid and case_key=issue.case_key),resolved_by=auth.uid(),updated_at=now(),version=version+1 where company_id=p_company and id=v_id;
  else
   if v_id<>rid or run.version is distinct from (p_command->>'version')::integer or p_command->>'decision' not in ('accepted','rejected') or length(trim(coalesce(p_command->>'notes',''))) not between 20 and 2000 then raise exception 'Review the current run/version and explain acceptance or rejection (20–2000 characters)';end if;
   gate:=cane_private.acceptance_gate(p_company,rid);
   if p_command->>'decision'='accepted' then
    if gate->>'ready' is distinct from 'true' then raise exception 'Staff acceptance is incomplete: required roles, current linked sources, devices and blocker/major issues must pass';end if;
    if (gate->>'open_minor')::integer>0 and length(trim(coalesce(p_command->>'minor_note',''))) not between 10 and 2000 then raise exception 'Explicitly acknowledge the remaining minor issues';end if;
   end if;
   update public.acceptance_runs set state=p_command->>'decision',version=version+1,closed_by=auth.uid(),closed_at=now(),close_note=trim(p_command->>'notes'),signoff_checks=gate||jsonb_build_object('minor_note',p_command->>'minor_note','controls',cane_private.acceptance_evidence(p_company,'reports',null,run.test_from),'reviewed_at',now()) where company_id=p_company and id=rid;
  end if;
 end if;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'acceptance.'||op,v_id,jsonb_build_object('run_id',case when op='create' then v_id else rid end,'case_key',p_command->>'case_key','request_key',p_key,'outcome',p_command->>'outcome','issue_before',case when op='issue_update' then to_jsonb(issue) else null end,'issue_status',p_command->>'status','resolution',p_command->>'resolution'));
 insert into cane_private.acceptance_requests values(p_company,p_key,p_command,v_id);return v_id;
end$$;
create function cane_private.acceptance_snapshot(p_company uuid,p_run uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare role_name text;finance boolean;run public.acceptance_runs;runs jsonb;results jsonb;issues jsonb;sources jsonb:='{}';opts jsonb;spec jsonb;catalog jsonb;progress jsonb;
begin
 select role into role_name from public.memberships where company_id=p_company and user_id=auth.uid();if role_name is null then raise exception 'Not authorized';end if;finance:=role_name in ('administrator','accountant');
 if (select count(*) from public.acceptance_runs where company_id=p_company)>50 then raise exception 'Acceptance run limit reached; pagination required';end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'title',title,'build',build,'state',state,'created_at',created_at,'test_from',test_from) order by created_at desc,id),'[]') into runs from public.acceptance_runs where company_id=p_company;
 if p_run is not null then select * into run from public.acceptance_runs where company_id=p_company and id=p_run;if not found then raise exception 'Company acceptance run required';end if;else select * into run from public.acceptance_runs where company_id=p_company order by created_at desc,id limit 1;end if;
 catalog:=coalesce(run.checklist,cane_private.acceptance_catalog());
 if run.id is not null then
  if (select count(*) from public.acceptance_results where company_id=p_company and run_id=run.id)>500 or (select count(*) from public.acceptance_issues where company_id=p_company and run_id=run.id)>100 then raise exception 'Acceptance run snapshot limit reached';end if;
  select coalesce(jsonb_agg(to_jsonb(x)-'company_id' order by x.case_key,x.attempt),'[]') into results from public.acceptance_results x where x.company_id=p_company and x.run_id=run.id and (finance or exists(select 1 from jsonb_array_elements(catalog) v where v->>'key'=x.case_key and v->>'role'=role_name));
  select coalesce(jsonb_agg(to_jsonb(x)-'company_id' order by x.created_at,x.id),'[]') into issues from public.acceptance_issues x where x.company_id=p_company and x.run_id=run.id and (finance or exists(select 1 from jsonb_array_elements(catalog) v where v->>'key'=x.case_key and v->>'role'=role_name));
  progress:=cane_private.acceptance_gate(p_company,run.id);
  for spec in select value from jsonb_array_elements(catalog) loop
   if not finance and role_name<>spec->>'role' then continue;end if;opts:='[]';
   if spec->>'kind' in ('purchase','production') then
    select coalesce(jsonb_agg(jsonb_build_object('id',id,'label',reference||' · '||date::text) order by date desc,id),'[]') into opts from public.operation_events where company_id=p_company and kind=spec->>'kind' and date>=run.test_from;
   elsif spec->>'kind'='lot' then
    select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'label',l.code||' · '||l.received_on::text) order by l.received_on desc,l.id),'[]') into opts from public.stock_lots l join public.stock_items si on si.company_id=l.company_id and si.id=l.item_id join public.operation_events e on e.company_id=l.company_id and e.id=l.event_id where l.company_id=p_company and si.kind='finished' and e.kind='production' and l.received_on>=run.test_from;
   elsif spec->>'kind'='invoice' then
    select coalesce(jsonb_agg(jsonb_build_object('id',id,'label',coalesce(number,'Draft')||' · '||invoice_date::text||' · '||state) order by invoice_date desc,id),'[]') into opts from public.sales_invoices where company_id=p_company and invoice_date>=run.test_from;
   elsif spec->>'kind'='receipt' then
    select coalesce(jsonb_agg(jsonb_build_object('id',id,'label',reference||' · '||receipt_date::text) order by receipt_date desc,id),'[]') into opts from public.sales_receipts where company_id=p_company and receipt_date>=run.test_from;
   elsif spec->>'kind'='statement' then
    select coalesce(jsonb_agg(jsonb_build_object('id',id,'label',reference||' · '||ends_on::text||' · '||state) order by ends_on desc,id),'[]') into opts from public.bank_reconciliations where company_id=p_company and ends_on>=run.test_from;
   elsif spec->>'kind'='reversal' then
    select coalesce(jsonb_agg(jsonb_build_object('id',id,'label',reference||' · '||posting_date::text) order by posting_date desc,id),'[]') into opts from public.journals where company_id=p_company and reversal_of is not null and posting_date>=run.test_from;
   end if;
   if jsonb_array_length(opts)>1000 then raise exception 'Acceptance source picker limit reached; narrow the test window or paginate';end if;
   sources:=sources||jsonb_build_object(spec->>'key',opts);
  end loop;
 end if;
 return jsonb_build_object('runs',runs,'run',case when run.id is null then null when finance then to_jsonb(run)-'company_id' else to_jsonb(run)-array['company_id','signoff_checks','close_note'] end,'cases',catalog,'results',coalesce(results,'[]'),'issues',coalesce(issues,'[]'),'sources',sources,'gate',progress);
end$$;
create function public.acceptance_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language sql security invoker set search_path='' as $$select cane_private.acceptance_command(p_company,p_key,p_command)$$;
create function public.acceptance_snapshot(p_company uuid,p_run uuid) returns jsonb language sql stable security invoker set search_path='' as $$select cane_private.acceptance_snapshot(p_company,p_run)$$;
revoke all on function cane_private.protect_acceptance(),cane_private.acceptance_catalog(),cane_private.acceptance_balance(uuid,uuid),cane_private.acceptance_evidence(uuid,text,uuid,date),cane_private.acceptance_gate(uuid,uuid) from public,anon,authenticated;
revoke all on function cane_private.acceptance_command(uuid,uuid,jsonb),public.acceptance_command(uuid,uuid,jsonb),cane_private.acceptance_snapshot(uuid,uuid),public.acceptance_snapshot(uuid,uuid) from public,anon,authenticated;
grant execute on function cane_private.acceptance_command(uuid,uuid,jsonb),public.acceptance_command(uuid,uuid,jsonb),cane_private.acceptance_snapshot(uuid,uuid),public.acceptance_snapshot(uuid,uuid) to authenticated;
alter table public.acceptance_results add check(case_key in ('setup','receive','produce','stock','sell','collect','reconcile','reports','correct','access_sales','access_production','access_inventory'));
alter table public.acceptance_issues add check(case_key in ('setup','receive','produce','stock','sell','collect','reconcile','reports','correct','access_sales','access_production','access_inventory'));

create or replace function cane_private.company_export(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_result jsonb:='{}';v_table text;v_rows jsonb;v_expr text;v_schema text;v_count bigint;
begin
 if not cane_private.has_role(p_company,array['administrator']) then raise exception 'Administrator required for company export';end if;
 foreach v_table in array array['companies','accounts','fiscal_periods','journals','journal_lines','customers','products','sales_settings','sales_invoices','sales_receipts','sales_credit_notes','pos_sales','sales_schedules','sales_schedule_occurrences','suppliers','stock_items','operation_settings','recipes','operation_events','stock_lots','company_profiles','bank_reconciliations','receipt_attachments','business_documents','cash_flow_reviews','staff_directory','setup_imports','acceptance_runs','acceptance_results','acceptance_issues','audit_events','sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests','cash_flow_requests','setup_requests','acceptance_requests'] loop
  v_schema:=case when v_table in ('sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests','cash_flow_requests','setup_requests','acceptance_requests') then 'cane_private' else 'public' end;
  execute format('select count(*) from %I.%I where %I=$1',v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_count using p_company;
  if v_count>50000 then raise exception 'Company export table limit exceeded; use a managed database backup';end if;
  select 'to_jsonb(t)'||coalesce(string_agg(format(' || jsonb_build_object(%L,t.%I::text)',column_name,column_name),''),'') into v_expr from information_schema.columns where table_schema=v_schema and table_name=v_table and data_type='numeric';
  execute format('select coalesce(jsonb_agg(%s),''[]''::jsonb) from %I.%I t where %I=$1',v_expr,v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_rows using p_company;
  v_result:=v_result||jsonb_build_object(v_table,v_rows);
 end loop;
 return jsonb_build_object('format','caneflow-company-v1','company_id',p_company,'schema_version','staff_acceptance_v5','exported_at',now(),'tables',v_result);
end; $$;




commit;
