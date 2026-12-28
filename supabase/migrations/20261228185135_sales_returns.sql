begin;
create table public.sales_returns(
 id uuid primary key,company_id uuid not null references public.companies(id),invoice_id uuid not null,
 date date not null check(isfinite(date)),reference text not null check(length(trim(reference)) between 1 and 80),reason text not null check(length(trim(reason)) between 3 and 400),
 disposition text not null check(disposition in ('restock','discard')),lines jsonb not null,return_number integer not null check(return_number>0),
 amount numeric(20,4) not null check(amount>0),cost numeric(20,4) not null check(cost>=0),refund numeric(20,4) not null check(refund>=0 and refund<=amount),method text check(method in ('cash','bank','mobile_money')),
 credit_id uuid not null,event_id uuid not null,refund_journal_id uuid,reversal_id uuid,refund_reversal_id uuid,
 created_by uuid not null references auth.users(id),created_at timestamptz not null default now(),
 unique(company_id,id),unique(company_id,reference),unique(company_id,credit_id),unique(company_id,event_id),unique(company_id,invoice_id,return_number),
 foreign key(company_id,invoice_id) references public.sales_invoices(company_id,id),foreign key(company_id,credit_id) references public.sales_credit_notes(company_id,id),foreign key(company_id,event_id) references public.operation_events(company_id,id),
 foreign key(company_id,refund_journal_id) references public.journals(company_id,id),foreign key(company_id,reversal_id) references public.journals(company_id,id),foreign key(company_id,refund_reversal_id) references public.journals(company_id,id),
 check((refund=0 and refund_journal_id is null and method is null) or (refund>0 and refund_journal_id is not null and method is not null))
);
create index sales_returns_invoice on public.sales_returns(company_id,invoice_id);create index sales_returns_actor on public.sales_returns(created_by);
create index sales_returns_refund_journal on public.sales_returns(company_id,refund_journal_id);create index sales_returns_reversal on public.sales_returns(company_id,reversal_id);create index sales_returns_refund_reversal on public.sales_returns(company_id,refund_reversal_id);
create table cane_private.return_requests(company_id uuid not null references public.companies(id),key uuid not null,request jsonb not null,result uuid not null,primary key(company_id,key));
alter table public.sales_returns enable row level security;alter table cane_private.return_requests enable row level security;
revoke all on public.sales_returns,cane_private.return_requests from public,anon,authenticated;
create function cane_private.protect_sales_return() returns trigger language plpgsql set search_path='' as $$begin
 if tg_op='UPDATE' then
  if old.reversal_id is null and new.reversal_id is not null and (to_jsonb(old)-array['reversal_id','refund_reversal_id'])=(to_jsonb(new)-array['reversal_id','refund_reversal_id']) then return new;end if;
 end if;raise exception 'Sales return facts are immutable; use the linked correction';end$$;
create trigger sales_returns_history before update or delete on public.sales_returns for each row execute function cane_private.protect_sales_return();
create function cane_private.return_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare op text:=p_command->>'action';rid uuid:=(p_command->>'id')::uuid;req cane_private.return_requests;i public.sales_invoices;ret public.sales_returns;sm public.sales_settings;om public.operation_settings;sale public.operation_events;ev public.operation_events;lot public.stock_lots;
 d date:=(p_command->>'date')::date;allowed text[];line jsonb;oldline jsonb;move record;alloc jsonb;allocs jsonb;lines jsonb:='[]';inbound jsonb:='[]';qty numeric;need numeric;sold_qty numeric;previous_qty numeric;previous_cost numeric;take_qty numeric;take_cost numeric;price numeric;total numeric:=0;cost numeric:=0;paid numeric;credited numeric;due numeric;refund numeric;money uuid;credit uuid:=gen_random_uuid();event uuid:=gen_random_uuid();cj uuid;sj uuid;fj uuid;rj uuid;rs uuid;rf uuid;code text;item uuid;seen uuid[]:='{}';product uuid;prior jsonb;field text;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Finance access required for sales returns';end if;
 if p_key is null or rid is null or op is null or octet_length(p_command::text)>30000 then raise exception 'Invalid return command';end if;
 allowed:=array['action','id','date','reason'];
 if op='return' then allowed:=allowed||array['invoice_id','reference','disposition','lines','method','expected_due','expected_refund','confirmed'];
 elsif op<>'reverse_return' then raise exception 'Unknown return action';end if;
 if exists(select 1 from jsonb_object_keys(p_command) k where not(k=any(allowed))) then raise exception 'Unexpected return field';end if;
 perform 1 from public.companies where id=p_company and environment='development' for update;if not found then raise exception 'Returns are development-only until production accounting is approved';end if;
 select * into req from cane_private.return_requests where company_id=p_company and key=p_key;
 if found then if req.request<>p_command then raise exception 'Return retry key conflicts';end if;return req.result;end if;
 if op='return' and ((select count(*) from public.sales_returns where company_id=p_company)>=2000 or (select count(*) from cane_private.return_requests where company_id=p_company)>=8000) then raise exception 'Sales return capacity reached; pagination required';end if;
 if d is null or not isfinite(d) or d>current_date or length(trim(coalesce(p_command->>'reason',''))) not between 3 and 400 then raise exception 'Use an actual date and explain the return/correction (3–400 characters)';end if;
 perform cane_private.stock_date(p_company,d);
 select * into sm from public.sales_settings where company_id=p_company;select * into om from public.operation_settings where company_id=p_company;
 if sm.company_id is null or om.company_id is null then raise exception 'Configure sales and stock mappings first';end if;
 if op='return' then
  if p_command->>'confirmed' is distinct from 'true' then raise exception 'Confirm inspected goods, customer credit and any refund already paid';end if;
  if p_command->>'disposition' not in ('restock','discard') or p_command->>'disposition' is null then raise exception 'Choose inspected restock or discard';end if;
  select * into i from public.sales_invoices where company_id=p_company and id=(p_command->>'invoice_id')::uuid and state='posted';if not found then raise exception 'Posted company invoice required';end if;
  select * into sale from public.operation_events where company_id=p_company and document_id=i.id and kind='sale' and reversal_id is null;if not found then raise exception 'Original unreversed stock-linked sale required';end if;
  if d<i.invoice_date or exists(select 1 from public.sales_receipts r left join public.journals j on j.company_id=r.company_id and j.id=r.reversal_id where r.company_id=p_company and r.invoice_id=i.id and (r.receipt_date>d or j.posting_date>d)) or exists(select 1 from public.sales_credit_notes c left join public.journals j on j.company_id=c.company_id and j.id=c.reversal_id where c.company_id=p_company and c.invoice_id=i.id and (c.date>d or j.posting_date>d)) or exists(select 1 from public.sales_returns r left join public.journals j on j.company_id=r.company_id and j.id=r.reversal_id where r.company_id=p_company and r.invoice_id=i.id and (r.date>d or j.posting_date>d)) then raise exception 'Return date must follow the invoice and its latest settlement or correction';end if;
  select coalesce(sum(amount),0) into paid from public.sales_receipts where company_id=p_company and invoice_id=i.id and reversal_id is null;
  paid:=paid-coalesce((select sum(r.refund) from public.sales_returns r where r.company_id=p_company and r.invoice_id=i.id and r.reversal_id is null),0);
  select coalesce(sum(amount),0) into credited from public.sales_credit_notes where company_id=p_company and invoice_id=i.id and reversal_id is null;due:=i.total-paid-credited;
  if jsonb_typeof(p_command->'lines') is distinct from 'array' then raise exception 'Return lines required';end if;
  if jsonb_array_length(p_command->'lines') not between 1 and 50 then raise exception 'Use 1–50 return products';end if;
  for line in select value from jsonb_array_elements(p_command->'lines') loop
   if exists(select 1 from jsonb_object_keys(line) k where k not in ('product_id','quantity','source_index')) then raise exception 'Return lines accept product, source index and quantity only';end if;
   if coalesce(line->>'source_index','') !~ '^[1-9][0-9]{0,5}$' then raise exception 'Select the inspected original sold batch';end if;
   product:=(line->>'product_id')::uuid;
   if product is null or product=any(seen) or coalesce(line->>'quantity','') !~ '^[1-9][0-9]{0,5}$' then raise exception 'Use each product once and whole bottle quantities from 1 to 999999';end if;seen:=array_append(seen,product);qty:=(line->>'quantity')::numeric;need:=qty;
   select coalesce(sum((x->>'quantity')::numeric),0),min((x->>'price')::numeric) into sold_qty,price from jsonb_array_elements(i.lines) x where x->>'product_id'=product::text;
   if sold_qty=0 then raise exception 'Product was not on this invoice';end if;
   select coalesce(sum((x->>'quantity')::numeric),0) into previous_qty from public.sales_returns r cross join lateral jsonb_array_elements(r.lines) x where r.company_id=p_company and r.invoice_id=i.id and r.reversal_id is null and x->>'product_id'=product::text;
   if qty>sold_qty-previous_qty then raise exception 'Return exceeds the remaining sold quantity';end if;
   allocs:='[]';
   for move in select x.value as data,x.ordinality as ordinal from jsonb_array_elements(sale.detail->'consumed') with ordinality x join public.stock_items si on si.company_id=p_company and si.id=(x.value->>'item_id')::uuid where si.product_id=product and x.ordinality=(line->>'source_index')::integer order by x.ordinality loop
    select coalesce(sum((a->>'quantity')::numeric),0),coalesce(sum((a->>'cost')::numeric),0) into previous_qty,previous_cost from public.sales_returns r cross join lateral jsonb_array_elements(r.lines) l cross join lateral jsonb_array_elements(l->'allocations') a where r.company_id=p_company and r.invoice_id=i.id and r.reversal_id is null and (a->>'source_index')::integer=move.ordinal;
    take_qty:=least(need,(move.data->>'quantity')::numeric-previous_qty);if take_qty<=0 then continue;end if;
    take_cost:=round((previous_qty+take_qty)*(move.data->>'cost')::numeric/(move.data->>'quantity')::numeric,4)-previous_cost;
    select * into lot from public.stock_lots where company_id=p_company and id=(move.data->>'lot_id')::uuid;
    if p_command->>'disposition'='restock' and lot.expires_on<d then raise exception 'Expired goods cannot be restocked; use inspected discard';end if;
    code:='RET-'||rid::text||'-'||move.ordinal::text;
    allocs:=allocs||jsonb_build_array(jsonb_build_object('source_index',move.ordinal,'source_lot',lot.id,'item_id',lot.item_id,'quantity',take_qty::text,'cost',take_cost::text,'return_lot',case when p_command->>'disposition'='restock' then code else null end));
    if p_command->>'disposition'='restock' then
     cost:=cost+take_cost;inbound:=inbound||jsonb_build_array(jsonb_build_object('item_id',lot.item_id,'quantity',take_qty::text,'cost',take_cost::text,'lot',code,'expiry',lot.expires_on,'source_lot',lot.id));
    end if;need:=need-take_qty;exit when need=0;
   end loop;
   if need<>0 then raise exception 'Return exceeds the selected original sold batch quantity or its trace is unavailable';end if;
   total:=total+price*qty;
   lines:=lines||jsonb_build_array(jsonb_build_object('product_id',product,'quantity',qty::text,'price',price::text,'amount',(price*qty)::text,'allocations',allocs));
  end loop;
  if total>i.total-credited then raise exception 'Return overlaps existing credits; review or reverse the allowance first';end if;
  refund:=greatest(total-due,0);
  foreach field in array array['expected_due','expected_refund'] loop
   if jsonb_typeof(p_command->field) is distinct from 'string' or coalesce(p_command->>field,'') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Review exact due and refund decimal strings';end if;
  end loop;
  if (p_command->>'expected_due')::numeric<>due or (p_command->>'expected_refund')::numeric<>refund then raise exception 'Invoice balance or refund changed; reload and review';end if;
  if refund>0 then
   money:=case p_command->>'method' when 'cash' then sm.cash when 'bank' then sm.bank when 'mobile_money' then sm.mobile_money end;if money is null then raise exception 'Choose the actual refund payment method';end if;
  end if;
  if (select count(*) from public.operation_events where company_id=p_company)>=2000 or (select count(*) from public.stock_lots where company_id=p_company)+jsonb_array_length(inbound)>3000 or (select count(*) from public.sales_credit_notes where company_id=p_company)>=5000 then raise exception 'Return would exceed workspace capacity; managed reporting required';end if;
  cj:=cane_private.post_internal(p_company,gen_random_uuid(),d,'DEV-RET-'||rid::text,'Development sales return: '||trim(p_command->>'reason'),jsonb_build_array(jsonb_build_object('account_id',sm.revenue,'debit',total::text,'credit','0'),jsonb_build_object('account_id',sm.receivable,'debit','0','credit',total::text)),null);
  insert into public.sales_credit_notes(id,company_id,invoice_id,date,reference,reason,amount,journal_id) values(credit,p_company,i.id,d,trim(p_command->>'reference'),trim(p_command->>'reason'),total,cj);
  if cost>0 then sj:=cane_private.post_internal(p_company,gen_random_uuid(),d,'DEV-RET-COST-'||rid::text,'Return of original sold stock cost',jsonb_build_array(jsonb_build_object('account_id',om.finished,'debit',cost::text,'credit','0'),jsonb_build_object('account_id',om.cogs,'debit','0','credit',cost::text)),null);else sj:=cj;end if;
  insert into public.operation_events(id,company_id,kind,reference,date,document_id,amount,detail,journal_id) values(event,p_company,'sales_return','RET-'||rid::text,d,i.id,cost,jsonb_build_object('return_id',rid,'inbound',inbound,'disposition',p_command->>'disposition'),sj);
  for line in select value from jsonb_array_elements(inbound) loop
   insert into public.stock_lots(company_id,item_id,event_id,code,received_on,expires_on,quantity,remaining,value,remaining_value) values(p_company,(line->>'item_id')::uuid,event,line->>'lot',d,(line->>'expiry')::date,(line->>'quantity')::numeric,(line->>'quantity')::numeric,(line->>'cost')::numeric,(line->>'cost')::numeric);
  end loop;
  if refund>0 then fj:=cane_private.post_internal(p_company,gen_random_uuid(),d,'DEV-RFD-'||rid::text,'Development refund already paid',jsonb_build_array(jsonb_build_object('account_id',sm.receivable,'debit',refund::text,'credit','0'),jsonb_build_object('account_id',money,'debit','0','credit',refund::text)),null);end if;
  insert into public.sales_returns(id,company_id,invoice_id,date,reference,reason,disposition,lines,amount,cost,refund,method,credit_id,event_id,refund_journal_id,created_by,return_number) values(rid,p_company,i.id,d,trim(p_command->>'reference'),trim(p_command->>'reason'),p_command->>'disposition',lines,total,cost,refund,case when refund>0 then p_command->>'method' else null end,credit,event,fj,auth.uid(),(select coalesce(max(return_number),0)+1 from public.sales_returns where company_id=p_company and invoice_id=i.id));
 else
  select * into ret from public.sales_returns where company_id=p_company and id=rid and reversal_id is null;if not found then raise exception 'Unreversed company return required';end if;
  if d<ret.date or exists(select 1 from public.sales_returns r where r.company_id=p_company and r.invoice_id=ret.invoice_id and r.reversal_id is null and r.return_number>ret.return_number) then raise exception 'Reverse later returns first and use a correction date on or after the return';end if;
  if exists(select 1 from public.stock_lots where company_id=p_company and event_id=ret.event_id and (remaining<>quantity or remaining_value<>value)) then raise exception 'Returned stock has been used; reverse downstream movements first';end if;
  select * into ev from public.operation_events where company_id=p_company and id=ret.event_id;
  select journal_id into cj from public.sales_credit_notes where company_id=p_company and id=ret.credit_id;
  rj:=cane_private.operation_reverse(p_company,cj,d,p_command->>'reason');
  if ev.journal_id=cj then rs:=rj;else rs:=cane_private.operation_reverse(p_company,ev.journal_id,d,p_command->>'reason');end if;
  if ret.refund_journal_id is not null then rf:=cane_private.operation_reverse(p_company,ret.refund_journal_id,d,p_command->>'reason');end if;
  update public.stock_lots set remaining=0,remaining_value=0 where company_id=p_company and event_id=ret.event_id;
  update public.operation_events set reversal_id=rs where company_id=p_company and id=ret.event_id;
  update public.sales_credit_notes set reversal_id=rj where company_id=p_company and id=ret.credit_id;
  update public.sales_returns set reversal_id=rj,refund_reversal_id=rf where company_id=p_company and id=rid;
 end if;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'sales_return.'||op,rid,jsonb_build_object('request_key',p_key,'reason',p_command->>'reason'));
 insert into cane_private.return_requests values(p_company,p_key,p_command,rid);return rid;
end$$;
create function public.return_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language sql security invoker set search_path='' as $$select cane_private.return_command(p_company,p_key,p_command)$$;
revoke all on function cane_private.return_command(uuid,uuid,jsonb),public.return_command(uuid,uuid,jsonb),cane_private.protect_sales_return() from public,anon,authenticated;
grant execute on function cane_private.return_command(uuid,uuid,jsonb),public.return_command(uuid,uuid,jsonb) to authenticated;
alter table public.operation_events drop constraint operation_events_kind_check;
alter table public.operation_events add constraint operation_events_kind_check check(kind in ('purchase','expense','payment','opening','waste','production','sale','cost_allocation','sales_return'));

-- Existing command paths share the return-aware settlement and correction controls.
create or replace function cane_private.stock_date(p_company uuid,p_date date) returns void language plpgsql set search_path='' as $$ begin
 if p_date is null or not isfinite(p_date) or p_date>current_date then raise exception 'Use an actual stock date, not a future date';end if;
 if exists(select 1 from public.operation_events e left join public.journals r on r.id=e.reversal_id and r.company_id=e.company_id where e.company_id=p_company and e.kind in ('purchase','opening','waste','production','sale','cost_allocation','sales_return') and (e.date>p_date or r.posting_date>p_date)) then raise exception 'Stock entries must follow the latest stock movement date';end if;
end $$;
create or replace function cane_private.receipt_post_internal(p_company uuid,p_receipt uuid,p_invoice uuid,p_key uuid,p_date date,p_amount text,p_method text,p_reference text) returns uuid language plpgsql security definer set search_path='' as $$
declare i public.sales_invoices;s public.sales_settings;v_paid numeric;v_credit numeric;v_amount numeric;v_account uuid;j uuid;begin
 if not cane_private.has_role(p_company,array['administrator','accountant','sales']) then raise exception 'Not authorized';end if;
 perform 1 from public.companies where id=p_company and environment='development' for update;if not found then raise exception 'Posting is development-only until tax configuration is approved';end if;
 select * into i from public.sales_invoices where company_id=p_company and id=p_invoice and state='posted';if not found then raise exception 'Receipt requires a posted invoice';end if;
 if p_date is null or not isfinite(p_date) or p_date<i.invoice_date or p_date>current_date then raise exception 'Receipt cannot predate the invoice or use a future/nonfinite date';end if;
 if coalesce(p_amount,'') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Amount must be a decimal string';end if;v_amount:=p_amount::numeric;
 select coalesce(sum(amount),0) into v_paid from public.sales_receipts where company_id=p_company and invoice_id=p_invoice and reversal_id is null;
 v_paid:=v_paid-coalesce((select sum(refund) from public.sales_returns where company_id=p_company and invoice_id=p_invoice and reversal_id is null),0);
 select coalesce(sum(amount),0) into v_credit from public.sales_credit_notes where company_id=p_company and invoice_id=p_invoice and reversal_id is null;
 if v_amount<=0 or v_amount>i.total-v_paid-v_credit then raise exception 'Receipt exceeds the outstanding balance after credit notes or is zero';end if;
 select * into s from public.sales_settings where company_id=p_company;
 v_account:=case p_method when 'cash' then s.cash when 'bank' then s.bank when 'mobile_money' then s.mobile_money end;if v_account is null then raise exception 'Configure payment accounts and choose cash, bank or mobile money';end if;
 j:=cane_private.post_internal(p_company,p_key,p_date,'DEV-RCT-'||p_receipt::text,'Development sales receipt',jsonb_build_array(jsonb_build_object('account_id',v_account,'debit',v_amount::text,'credit','0'),jsonb_build_object('account_id',s.receivable,'debit','0','credit',v_amount::text)),null);
 insert into public.sales_receipts(id,company_id,invoice_id,amount,receipt_date,method,reference,journal_id) values(p_receipt,p_company,p_invoice,v_amount,p_date,p_method,trim(p_reference),j);return p_receipt;
end;$$;
create or replace function cane_private.sales_extra_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare op text:=p_command->>'action';v_id uuid:=(p_command->>'id')::uuid;old_req cane_private.sales_extra_requests;i public.sales_invoices;c public.sales_credit_notes;s public.sales_schedules;m public.sales_settings;
 v_amount numeric;v_paid numeric;v_credit numeric;v_due numeric;v_tendered numeric;v_change numeric;j uuid;v_result uuid;v_date date;v_next date;v_month date;v_lines jsonb:='[]';l jsonb;v_seen uuid[]:='{}';v_n integer;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant','sales']) then raise exception 'Not authorized';end if;
 if op in ('credit','reverse_credit') and not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Finance access required for credit notes';end if;
 if p_key is null or v_id is null or op is null or octet_length(p_command::text)>200000 then raise exception 'Invalid sales workflow command';end if;
 perform 1 from public.companies where id=p_company for update;
 select * into old_req from cane_private.sales_extra_requests where company_id=p_company and key=p_key;
 if found then if old_req.request<>p_command then raise exception 'Retry key conflicts';end if;return old_req.result;end if;
 v_result:=v_id;
 if op='checkout' then
  if not exists(select 1 from public.companies where id=p_company and environment='development') then raise exception 'Checkout is development-only until tax configuration is approved';end if;
  if not exists(select 1 from public.operation_settings where company_id=p_company) then raise exception 'Configure stock control before POS checkout';end if;
  v_date:=(p_command->>'date')::date;if v_date is distinct from current_date then raise exception 'Checkout must use today''s actual date';end if;
  if jsonb_typeof(p_command->'expected_total') is distinct from 'string' or coalesce(p_command->>'expected_total','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' or jsonb_typeof(p_command->'tendered') is distinct from 'string' or coalesce(p_command->>'tendered','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Expected total and received amount must be exact decimal strings';end if;
  if jsonb_typeof(p_command->'lines') is distinct from 'array' then raise exception 'Cart lines required';end if;
  for l in select value from jsonb_array_elements(p_command->'lines') loop
   if (l->>'product_id')::uuid=any(v_seen) then raise exception 'Each cart product must appear once';end if;v_seen:=array_append(v_seen,(l->>'product_id')::uuid);
  end loop;
  v_result:=(p_command->>'invoice_id')::uuid;if v_result is null or nullif(p_command->>'receipt_id','') is null then raise exception 'Invoice and receipt IDs required';end if;
  perform cane_private.sales_command_base(p_company,gen_random_uuid(),jsonb_build_object('action','draft','id',v_result,'version',0,'customer_id',p_command->>'customer_id','date',v_date,'due_date',v_date,'notes','Development POS · '||coalesce(p_command->>'reference',''),'pricing',coalesce(p_command->>'pricing','retail'),'lines',p_command->'lines'));
  select * into i from public.sales_invoices where company_id=p_company and id=v_result;
  if i.total<>(p_command->>'expected_total')::numeric then raise exception 'Cart price changed; refresh and review the total before recording payment';end if;
  v_tendered:=(p_command->>'tendered')::numeric;v_change:=v_tendered-i.total;
  if v_change<0 or (p_command->>'method'<>'cash' and v_change<>0) then raise exception 'Received amount must cover the total; only cash can include change';end if;
  perform cane_private.invoice_post_internal(p_company,v_result,i.version,gen_random_uuid());
  perform cane_private.invoice_stock_internal(p_company,v_result);
  perform cane_private.receipt_post_internal(p_company,(p_command->>'receipt_id')::uuid,v_result,gen_random_uuid(),v_date,i.total::text,p_command->>'method',p_command->>'reference');
  insert into public.pos_sales(id,company_id,invoice_id,receipt_id,date,method,tendered,change,cashier,reference) values(v_id,p_company,v_result,(p_command->>'receipt_id')::uuid,v_date,p_command->>'method',v_tendered,v_change,auth.uid(),trim(p_command->>'reference'));
 elsif op='credit' then
  if not exists(select 1 from public.companies where id=p_company and environment='development') then raise exception 'Credit notes are development-only until tax configuration is approved';end if;
  select * into i from public.sales_invoices where company_id=p_company and id=(p_command->>'invoice_id')::uuid and state='posted';if not found then raise exception 'Posted company invoice required';end if;
  v_date:=(p_command->>'date')::date;if v_date is null or not isfinite(v_date) or v_date<i.invoice_date or v_date>current_date then raise exception 'Use an actual credit date on or after the invoice';end if;
  if jsonb_typeof(p_command->'amount') is distinct from 'string' or coalesce(p_command->>'amount','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' or jsonb_typeof(p_command->'expected_due') is distinct from 'string' or coalesce(p_command->>'expected_due','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Credit and reviewed balance must be exact decimal strings';end if;
  select coalesce(sum(amount),0) into v_paid from public.sales_receipts where company_id=p_company and invoice_id=i.id and reversal_id is null;
  v_paid:=v_paid-coalesce((select sum(refund) from public.sales_returns where company_id=p_company and invoice_id=i.id and reversal_id is null),0);
  select coalesce(sum(amount),0) into v_credit from public.sales_credit_notes where company_id=p_company and invoice_id=i.id and reversal_id is null;
  v_due:=i.total-v_paid-v_credit;v_amount:=(p_command->>'amount')::numeric;
  if v_due<>(p_command->>'expected_due')::numeric then raise exception 'Invoice balance changed; reload and review before crediting';end if;
  if v_amount<=0 or v_amount>v_due then raise exception 'Credit exceeds the unpaid balance or is zero; customer refunds are not supported';end if;
  if length(trim(coalesce(p_command->>'reason',''))) not between 3 and 500 then raise exception 'Explain the credit allowance (3–500 characters)';end if;
  select * into m from public.sales_settings where company_id=p_company;
  j:=cane_private.post_internal(p_company,p_key,v_date,'DEV-CN-'||v_id::text,'Development credit allowance: '||left(trim(p_command->>'reason'),400),jsonb_build_array(jsonb_build_object('account_id',m.revenue,'debit',v_amount::text,'credit','0'),jsonb_build_object('account_id',m.receivable,'debit','0','credit',v_amount::text)),null);
  insert into public.sales_credit_notes(id,company_id,invoice_id,date,reference,reason,amount,journal_id) values(v_id,p_company,i.id,v_date,trim(p_command->>'reference'),trim(p_command->>'reason'),v_amount,j);
 elsif op='reverse_credit' then
  if exists(select 1 from public.sales_returns where company_id=p_company and credit_id=v_id) then raise exception 'Use sales return correction for this stock-linked credit';end if;
  if not exists(select 1 from public.companies where id=p_company and environment='development') then raise exception 'Credit corrections are development-only';end if;
  select * into c from public.sales_credit_notes where company_id=p_company and id=v_id and reversal_id is null;if not found then raise exception 'Unreversed company credit note required';end if;
  v_date:=(p_command->>'date')::date;if v_date is null or not isfinite(v_date) or v_date<c.date or v_date>current_date then raise exception 'Use an actual reversal date on or after the credit';end if;
  j:=cane_private.operation_reverse(p_company,c.journal_id,v_date,p_command->>'reason');
  update public.sales_credit_notes set reversal_id=j where company_id=p_company and id=v_id;
 elsif op='schedule_save' then
  if exists(select 1 from public.sales_schedules where id=v_id and company_id<>p_company) then raise exception 'Schedule ID unavailable';end if;
  select * into s from public.sales_schedules where company_id=p_company and id=v_id;
  if (s.id is null and (p_command->>'version')::integer is distinct from 0) or (s.id is not null and s.version is distinct from (p_command->>'version')::integer) then raise exception 'Schedule changed; reload';end if;
  if not exists(select 1 from public.customers where company_id=p_company and id=(p_command->>'customer_id')::uuid and active) then raise exception 'Active company customer required';end if;
  if coalesce(p_command->>'pricing','') not in ('retail','wholesale') then raise exception 'Choose retail or wholesale pricing';end if;
  if jsonb_typeof(p_command->'lines') is distinct from 'array' or jsonb_array_length(p_command->'lines') not between 1 and 50 then raise exception 'Use 1–50 recurring product lines';end if;
  for l in select value from jsonb_array_elements(p_command->'lines') loop
   perform cane_private.unit_price(p_company,(l->>'product_id')::uuid,p_command->>'pricing');
   if coalesce(l->>'quantity','') !~ '^[1-9][0-9]{0,5}$' or (l->>'product_id')::uuid=any(v_seen) then raise exception 'Use whole recurring quantities and each product once';end if;v_seen:=array_append(v_seen,(l->>'product_id')::uuid);
   v_lines:=v_lines||jsonb_build_array(jsonb_build_object('product_id',l->>'product_id','quantity',l->>'quantity'));
  end loop;
  v_date:=(p_command->>'starts_on')::date;
  if s.id is not null and exists(select 1 from public.sales_schedule_occurrences where company_id=p_company and schedule_id=v_id) and (s.starts_on is distinct from v_date or s.interval_months is distinct from (p_command->>'interval_months')::integer) then raise exception 'Used schedule cadence is immutable; create a replacement schedule';end if;
  v_next:=case when s.id is null then v_date else s.next_date end;
  if s.id is not null and not exists(select 1 from public.sales_schedule_occurrences where company_id=p_company and schedule_id=v_id) then v_next:=v_date;end if;
  insert into public.sales_schedules(id,company_id,name,customer_id,pricing,lines,starts_on,next_date,ends_on,interval_months,anchor_day,terms_days,active)
   values(v_id,p_company,trim(p_command->>'name'),(p_command->>'customer_id')::uuid,p_command->>'pricing',v_lines,v_date,v_next,nullif(p_command->>'ends_on','')::date,(p_command->>'interval_months')::integer,extract(day from v_date)::integer,(p_command->>'terms_days')::integer,(p_command->>'active')::boolean)
   on conflict(id) do update set name=excluded.name,customer_id=excluded.customer_id,pricing=excluded.pricing,lines=excluded.lines,starts_on=excluded.starts_on,next_date=excluded.next_date,ends_on=excluded.ends_on,interval_months=excluded.interval_months,anchor_day=excluded.anchor_day,terms_days=excluded.terms_days,active=excluded.active,version=sales_schedules.version+1 where sales_schedules.company_id=p_company;
  get diagnostics v_n=row_count;if v_n<>1 then raise exception 'Schedule ID unavailable';end if;
 elsif op='schedule_generate' then
  select * into s from public.sales_schedules where company_id=p_company and id=v_id;
  if not found or s.version is distinct from (p_command->>'version')::integer then raise exception 'Schedule changed; reload';end if;
  if not s.active or s.next_date>current_date or (s.ends_on is not null and s.next_date>s.ends_on) then raise exception 'No due active occurrence to generate';end if;
  v_result:=(p_command->>'invoice_id')::uuid;if v_result is null then raise exception 'Draft invoice ID required';end if;
  perform cane_private.sales_command_base(p_company,gen_random_uuid(),jsonb_build_object('action','draft','id',v_result,'version',0,'customer_id',s.customer_id,'date',s.next_date,'due_date',s.next_date+s.terms_days,'pricing',s.pricing,'notes','Recurring draft · '||s.name,'lines',s.lines));
  insert into public.sales_schedule_occurrences(company_id,schedule_id,date,invoice_id) values(p_company,v_id,s.next_date,v_result);
  v_month:=(date_trunc('month',s.next_date)+make_interval(months=>s.interval_months))::date;
  v_next:=v_month+(least(s.anchor_day,extract(day from(v_month+interval '1 month - 1 day'))::integer)-1);
  update public.sales_schedules set next_date=v_next,active=case when ends_on is not null and v_next>ends_on then false else active end,version=version+1 where company_id=p_company and id=v_id;
 else raise exception 'Unknown sales workflow action';end if;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'sales_extra.'||op,v_id,jsonb_build_object('request_key',p_key,'result_id',v_result));
 insert into cane_private.sales_extra_requests values(p_company,p_key,p_command,v_result);return v_result;
end;$$;
create or replace function cane_private.sales_command_base(p_company uuid,p_key uuid,p_command jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare op text:=p_command->>'action'; v_id uuid:=(p_command->>'id')::uuid; v_request cane_private.sales_requests%rowtype;
 v_customer public.customers%rowtype; v_product public.products%rowtype; v_invoice public.sales_invoices%rowtype;
 v_receipt public.sales_receipts%rowtype; v_settings public.sales_settings%rowtype;
 v_line jsonb; v_lines jsonb:='[]'; v_amount numeric; v_total numeric:=0; v_qty integer;
 v_pricing text;v_unit numeric;v_wholesale numeric;
 v_journal uuid; v_account uuid; v_number text; v_kind text; v_active boolean; v_count integer:=0;
begin
 if not cane_private.has_role(p_company,array['administrator','accountant','sales']) then raise exception 'Not authorized'; end if;
 perform 1 from public.companies where id=p_company for update;
 if p_key is null or v_id is null or op is null or octet_length(p_command::text)>200000 then raise exception 'Invalid sales command'; end if;
 if op in ('customer','product','draft','post') and (p_command->>'version' is null or coalesce(p_command->>'version','') !~ '^[0-9]{1,9}$') then raise exception 'Record version required'; end if;
 -- Check role BEFORE replay, so revoked financial permissions cannot replay a command.
 if op not in ('customer','draft','discard') and not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Not authorized'; end if;
 if op='settings' and not cane_private.has_role(p_company,array['administrator']) then raise exception 'Not authorized'; end if;
 select * into v_request from cane_private.sales_requests where company_id=p_company and key=p_key;
 if found then
  if v_request.request<>p_command then raise exception 'Idempotency key conflicts with another request'; end if;
  return v_request.result;
 end if;
 if op='customer' then
  select * into v_customer from public.customers where company_id=p_company and id=v_id;
  if found then
   if v_customer.version<>(p_command->>'version')::integer then raise exception 'Record changed; refresh before saving'; end if;
   update public.customers set name=trim(p_command->>'name'),email=trim(coalesce(p_command->>'email','')),phone=trim(coalesce(p_command->>'phone','')),
    address=trim(coalesce(p_command->>'address','')),active=(p_command->>'active')::boolean,version=version+1 where company_id=p_company and id=v_id;
  else
   if coalesce((p_command->>'version')::integer,0)<>0 then raise exception 'Customer not found'; end if;
   insert into public.customers(id,company_id,name,email,phone,address,active) values(v_id,p_company,trim(p_command->>'name'),trim(coalesce(p_command->>'email','')),trim(coalesce(p_command->>'phone','')),trim(coalesce(p_command->>'address','')),(p_command->>'active')::boolean);
  end if;
 elsif op='product' then
  if jsonb_typeof(p_command->'price') is distinct from 'string' or coalesce(p_command->>'price','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' then raise exception 'Price must be a decimal string'; end if;
  select * into v_product from public.products where company_id=p_company and id=v_id;
  if p_command ? 'wholesale_price' then
   if p_command->'wholesale_price'<>'null'::jsonb and (jsonb_typeof(p_command->'wholesale_price') is distinct from 'string' or coalesce(p_command->>'wholesale_price','') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$') then raise exception 'Wholesale price must be a decimal string or null';end if;
   v_wholesale:=(p_command->>'wholesale_price')::numeric;if v_wholesale<=0 then raise exception 'Wholesale price must be positive';end if;
  else v_wholesale:=v_product.wholesale_price;end if;
  if found then
   if v_product.version<>(p_command->>'version')::integer then raise exception 'Record changed; refresh before saving'; end if;
   update public.products set sku=upper(trim(p_command->>'sku')),name=trim(p_command->>'name'),size_ml=(p_command->>'size_ml')::integer,
    price=(p_command->>'price')::numeric,wholesale_price=v_wholesale,active=(p_command->>'active')::boolean,version=version+1 where company_id=p_company and id=v_id;
  else
   if coalesce((p_command->>'version')::integer,0)<>0 then raise exception 'Product not found'; end if;
   insert into public.products(id,company_id,sku,name,size_ml,price,wholesale_price,active,source) values(v_id,p_company,upper(trim(p_command->>'sku')),trim(p_command->>'name'),(p_command->>'size_ml')::integer,(p_command->>'price')::numeric,v_wholesale,(p_command->>'active')::boolean,coalesce(p_command->>'source',''));
  end if;
 elsif op='settings' then
  foreach v_number in array array['receivable','revenue','cash','bank','mobile_money'] loop
   v_account:=(p_command->>v_number)::uuid;
   v_kind:=case when v_number='revenue' then 'Revenue' else 'Asset' end;
   if v_account is null or not exists(select 1 from public.accounts where company_id=p_company and id=v_account and kind=v_kind and active) then raise exception 'Choose active company accounts of the correct type'; end if;
  end loop;
  if (select count(distinct value) from jsonb_each_text(p_command) where key in ('receivable','revenue','cash','bank','mobile_money'))<>5 then raise exception 'Choose distinct control and payment accounts'; end if;
  insert into public.sales_settings(company_id,receivable,revenue,cash,bank,mobile_money) values(p_company,(p_command->>'receivable')::uuid,(p_command->>'revenue')::uuid,(p_command->>'cash')::uuid,(p_command->>'bank')::uuid,(p_command->>'mobile_money')::uuid)
  on conflict(company_id) do update set receivable=excluded.receivable,revenue=excluded.revenue,cash=excluded.cash,bank=excluded.bank,mobile_money=excluded.mobile_money;
  -- A posted receivable must keep its original control account; mappings freeze after posting.
  if exists(select 1 from public.sales_invoices where company_id=p_company and journal_id is not null) then raise exception 'Account mappings freeze after the first invoice posts'; end if;
 elsif op='draft' then
  v_pricing:=coalesce(p_command->>'pricing','retail');if v_pricing not in ('retail','wholesale') then raise exception 'Choose retail or wholesale pricing';end if;
  select * into v_invoice from public.sales_invoices where company_id=p_company and id=v_id;
  if found and (v_invoice.state<>'draft' or v_invoice.version<>(p_command->>'version')::integer) then raise exception 'Invoice changed; refresh before saving'; end if;
  if not found and coalesce((p_command->>'version')::integer,0)<>0 then raise exception 'Invoice not found'; end if;
  select * into v_customer from public.customers where company_id=p_company and id=(p_command->>'customer_id')::uuid and active;
  if not found then raise exception 'Choose an active customer'; end if;
  if jsonb_typeof(p_command->'lines') is distinct from 'array' then raise exception 'Invoice lines required'; end if;
  if jsonb_array_length(p_command->'lines') not between 1 and 50 then raise exception 'Use 1–50 invoice lines'; end if;
  for v_line in select value from jsonb_array_elements(p_command->'lines') loop
   select * into v_product from public.products where company_id=p_company and id=(v_line->>'product_id')::uuid and active;
   if not found then raise exception 'Product must be reviewed, active and belong to this company'; end if;
   if coalesce(v_line->>'quantity','') !~ '^[1-9][0-9]{0,5}$' then raise exception 'Use whole bottle quantities from 1 to 999999'; end if;
   v_qty:=(v_line->>'quantity')::integer; v_unit:=cane_private.unit_price(p_company,v_product.id,v_pricing);v_amount:=v_unit*v_qty; v_total:=v_total+v_amount;
   if v_total>=10000000000000000 then raise exception 'Invoice total exceeds supported precision'; end if;
   v_lines:=v_lines||jsonb_build_array(jsonb_build_object('product_id',v_product.id,'sku',v_product.sku,'name',v_product.name,'size_ml',v_product.size_ml,'quantity',v_qty::text,'price',v_unit::text,'total',v_amount::numeric(20,4)::text));
  end loop;
  insert into public.sales_invoices(id,company_id,customer_id,invoice_date,due_date,notes,lines,total,customer_snapshot,pricing)
   values(v_id,p_company,v_customer.id,(p_command->>'date')::date,(p_command->>'due_date')::date,trim(coalesce(p_command->>'notes','')),v_lines,v_total,to_jsonb(v_customer)-array['company_id','version','active'],v_pricing)
   on conflict(id) do update set customer_id=excluded.customer_id,invoice_date=excluded.invoice_date,due_date=excluded.due_date,notes=excluded.notes,lines=excluded.lines,total=excluded.total,customer_snapshot=excluded.customer_snapshot,pricing=excluded.pricing,version=sales_invoices.version+1 where sales_invoices.company_id=p_company;
  get diagnostics v_count=row_count;
  if v_count<>1 then raise exception 'Invoice identifier already used'; end if;
 elsif op in ('post','discard','cancel','receipt') then
  select * into v_invoice from public.sales_invoices where company_id=p_company and id=case when op='receipt' then (p_command->>'invoice_id')::uuid else v_id end;
  if not found then raise exception 'Invoice not found'; end if;
  if op='discard' then
   if v_invoice.state<>'draft' then raise exception 'Only drafts can be discarded'; end if;
   update public.sales_invoices set state='cancelled',version=version+1 where company_id=p_company and id=v_id;
  else
   if not exists(select 1 from public.companies where id=p_company and environment='development') then raise exception 'Posting is development-only until tax configuration is approved'; end if;
   select * into v_settings from public.sales_settings where company_id=p_company;
   if not found then raise exception 'Administrator must configure sales account mappings'; end if;
   if op='post' then
    perform cane_private.invoice_post_internal(p_company,v_id,(p_command->>'version')::integer,p_key);
   elsif op='cancel' then
    if v_invoice.state<>'posted' then raise exception 'Only posted invoices can be cancelled'; end if;
    if exists(select 1 from public.sales_credit_notes where company_id=p_company and invoice_id=v_id and reversal_id is null) then raise exception 'Reverse credit notes before cancelling this invoice';end if;
    if exists(select 1 from public.sales_receipts where company_id=p_company and invoice_id=v_id and reversal_id is null) then raise exception 'Reverse all receipts before cancelling this invoice'; end if;
    if (p_command->>'date')::date<v_invoice.invoice_date then raise exception 'Reversal cannot predate the invoice'; end if;
    v_journal:=cane_private.reverse_journal_core(p_company,v_invoice.journal_id,p_key,(p_command->>'date')::date,p_command->>'reason');
    update public.sales_invoices set state='cancelled',reversal_id=v_journal,version=version+1 where company_id=p_company and id=v_id;
   else
    if jsonb_typeof(p_command->'amount') is distinct from 'string' then raise exception 'Amount must be a decimal string';end if;
    perform cane_private.receipt_post_internal(p_company,v_id,v_invoice.id,p_key,(p_command->>'date')::date,p_command->>'amount',p_command->>'method',p_command->>'reference');
   end if;
  end if;
 elsif op='reverse_receipt' then
  if not exists(select 1 from public.companies where id=p_company and environment='development') then raise exception 'Posting is development-only until tax configuration is approved'; end if;
  select * into v_receipt from public.sales_receipts where company_id=p_company and id=v_id and reversal_id is null;
  if not found then raise exception 'Active receipt not found'; end if;
  if (p_command->>'date')::date<v_receipt.receipt_date then raise exception 'Reversal cannot predate the receipt'; end if;
  if exists(select 1 from public.sales_returns where company_id=p_company and invoice_id=v_receipt.invoice_id and reversal_id is null and date>(p_command->>'date')::date) then raise exception 'Receipt correction must follow active return dates';end if;
  if coalesce((select sum(amount) from public.sales_receipts where company_id=p_company and invoice_id=v_receipt.invoice_id and reversal_id is null and id<>v_id),0)<coalesce((select sum(refund) from public.sales_returns where company_id=p_company and invoice_id=v_receipt.invoice_id and reversal_id is null),0) then raise exception 'Correct refunded sales returns before reversing the collected receipts';end if;
  v_journal:=cane_private.reverse_journal_core(p_company,v_receipt.journal_id,p_key,(p_command->>'date')::date,p_command->>'reason');
  update public.sales_receipts set reversal_id=v_journal where company_id=p_company and id=v_id;
 else raise exception 'Unknown sales action';
 end if;
 insert into public.audit_events(company_id,actor_id,action,entity_id,detail) values(p_company,auth.uid(),'sales.'||op,v_id,jsonb_build_object('request_key',p_key));
 insert into cane_private.sales_requests values(p_company,p_key,p_command,v_id);
 return v_id;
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
   if exists(select 1 from public.operation_events where company_id=p_company and id=(p_command->>'event_id')::uuid and kind='sales_return') then raise exception 'Use sales return correction for this linked movement';end if;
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
create or replace function cane_private.reverse_journal(p_company uuid,p_journal uuid,p_key uuid,p_date date,p_reason text) returns uuid language plpgsql security definer set search_path='' as $$ begin
 if not cane_private.has_role(p_company,array['administrator','accountant']) then raise exception 'Not authorized';end if;
 perform 1 from public.companies where id=p_company for update;
 if exists(select 1 from public.sales_invoices where company_id=p_company and journal_id=p_journal) or exists(select 1 from public.sales_receipts where company_id=p_company and journal_id=p_journal) or exists(select 1 from public.operation_events where company_id=p_company and journal_id=p_journal) then raise exception 'Use the sales workspace or operations workspace for linked reversals';end if;
 if exists(select 1 from public.sales_credit_notes where company_id=p_company and journal_id=p_journal) then raise exception 'Use credit note correction to reverse this journal';end if;
 if exists(select 1 from public.sales_returns where company_id=p_company and refund_journal_id=p_journal) then raise exception 'Use sales return correction for this linked refund';end if;
 return cane_private.reverse_journal_core(p_company,p_journal,p_key,p_date,p_reason);end $$;
create or replace function cane_private.sales_snapshot_base(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_result jsonb; begin
 if not cane_private.has_role(p_company,array['administrator','accountant','sales']) then raise exception 'Not authorized'; end if;
 if (select count(*) from public.customers where company_id=p_company)>1000 or (select count(*) from public.products where company_id=p_company)>1000
 or (select count(*) from public.sales_invoices where company_id=p_company)>1000 or (select count(*) from public.sales_receipts where company_id=p_company)>5000 then raise exception 'Sales workspace limit reached; paginated reporting required'; end if;
 select jsonb_build_object(
 'customers',coalesce((select jsonb_agg(to_jsonb(c)-'company_id' order by c.name,c.id) from public.customers c where c.company_id=p_company),'[]'),
 'products',coalesce((select jsonb_agg((to_jsonb(p)-array['company_id','price','wholesale_price'])||jsonb_build_object('price',p.price::text,'wholesale_price',p.wholesale_price::text) order by p.name,p.size_ml,p.id) from public.products p where p.company_id=p_company),'[]'),
 'invoices',coalesce((select jsonb_agg((to_jsonb(i)-array['company_id','total'])||jsonb_build_object('total',i.total::text,'credited',coalesce((select sum(amount) from public.sales_credit_notes cn where cn.company_id=p_company and cn.invoice_id=i.id and cn.reversal_id is null),0)::text,'paid',(coalesce((select sum(r.amount) from public.sales_receipts r where r.company_id=p_company and r.invoice_id=i.id and r.reversal_id is null),0)-coalesce((select sum(r.refund) from public.sales_returns r where r.company_id=p_company and r.invoice_id=i.id and r.reversal_id is null),0))::text) order by i.invoice_date desc,i.id) from public.sales_invoices i where i.company_id=p_company),'[]'),
 'receipts',coalesce((select jsonb_agg((to_jsonb(r)-array['company_id','amount'])||jsonb_build_object('amount',r.amount::text) order by r.receipt_date desc,r.id) from public.sales_receipts r where r.company_id=p_company),'[]'),
 'settings',(select to_jsonb(s)-array['company_id','next_number'] from public.sales_settings s where s.company_id=p_company),
 'accounts',case when cane_private.has_role(p_company,array['administrator','accountant']) then coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'code',a.code,'name',a.name,'kind',a.kind) order by a.code) from public.accounts a where a.company_id=p_company and a.active),'[]') else '[]'::jsonb end
 ) into v_result;
 if (select count(*) from public.sales_credit_notes where company_id=p_company)>5000 or (select count(*) from public.pos_sales where company_id=p_company)>2000 or (select count(*) from public.sales_schedules where company_id=p_company)>1000 or (select count(*) from public.sales_schedule_occurrences where company_id=p_company)>5000 then raise exception 'Sales workflow limit reached; paginated reporting required';end if;
 if (select count(*) from public.sales_returns where company_id=p_company)>2000 then raise exception 'Sales returns snapshot limit reached';end if;
 return v_result||jsonb_build_object(
 'return_sources',case when cane_private.has_role(p_company,array['administrator','accountant']) then coalesce((select jsonb_agg(jsonb_build_object('invoice_id',e.document_id,'product_id',si.product_id,'source_index',x.ordinality,'lot_id',l.id,'code',l.code,'expiry',l.expires_on,'remaining',((x.value->>'quantity')::numeric-coalesce((select sum((a->>'quantity')::numeric) from public.sales_returns rt cross join lateral jsonb_array_elements(rt.lines) rl cross join lateral jsonb_array_elements(rl->'allocations') a where rt.company_id=p_company and rt.invoice_id=e.document_id and rt.reversal_id is null and (a->>'source_index')::integer=x.ordinality),0))::text) order by e.date,e.id,x.ordinality) from public.operation_events e cross join lateral jsonb_array_elements(coalesce(e.detail->'consumed','[]')) with ordinality x join public.stock_items si on si.company_id=e.company_id and si.id=(x.value->>'item_id')::uuid join public.stock_lots l on l.company_id=e.company_id and l.id=(x.value->>'lot_id')::uuid where e.company_id=p_company and e.kind='sale' and e.reversal_id is null),'[]') else '[]'::jsonb end,
 'returns',coalesce((select jsonb_agg((to_jsonb(r)-array['company_id','amount','cost','refund','lines'])||jsonb_build_object('amount',r.amount::text,'refund',r.refund::text,'cost',case when cane_private.has_role(p_company,array['administrator','accountant']) then r.cost::text else null end,'lines',case when cane_private.has_role(p_company,array['administrator','accountant']) then r.lines else (select jsonb_agg(l-'allocations') from jsonb_array_elements(r.lines) l) end) order by r.date desc,r.return_number desc,r.id) from public.sales_returns r where company_id=p_company),'[]'),
 'credits',coalesce((select jsonb_agg((to_jsonb(c)-array['company_id','amount'])||jsonb_build_object('amount',c.amount::text) order by c.date desc,c.id) from public.sales_credit_notes c where company_id=p_company),'[]'),
 'checkouts',coalesce((select jsonb_agg((to_jsonb(c)-array['company_id','tendered','change'])||jsonb_build_object('tendered',c.tendered::text,'change',c.change::text) order by c.date desc,c.id) from public.pos_sales c where company_id=p_company),'[]'),
 'schedules',coalesce((select jsonb_agg(to_jsonb(s)-'company_id' order by s.next_date,s.id) from public.sales_schedules s where company_id=p_company),'[]'),
 'occurrences',coalesce((select jsonb_agg(to_jsonb(o)-'company_id' order by o.date desc,o.schedule_id) from public.sales_schedule_occurrences o where company_id=p_company),'[]'));
end $$;
create or replace function cane_private.acceptance_evidence(c uuid,k text,e uuid,since date) returns jsonb language plpgsql stable security definer set search_path='' as $$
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
  ar:=ar+coalesce((select sum(ret.refund) from public.sales_returns ret join public.sales_invoices si on si.company_id=ret.company_id and si.id=ret.invoice_id where ret.company_id=c and si.state='posted' and ret.reversal_id is null),0)-coalesce((select sum(x.amount) from public.sales_receipts x join public.sales_invoices y on y.company_id=x.company_id and y.id=x.invoice_id where x.company_id=c and y.state='posted' and x.reversal_id is null),0)-coalesce((select sum(x.amount) from public.sales_credit_notes x join public.sales_invoices y on y.company_id=x.company_id and y.id=x.invoice_id where x.company_id=c and y.state='posted' and x.reversal_id is null),0)-cane_private.acceptance_balance(c,sm.receivable);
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
create or replace function cane_private.company_export(p_company uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_result jsonb:='{}';v_table text;v_rows jsonb;v_expr text;v_schema text;v_count bigint;
begin
 if not cane_private.has_role(p_company,array['administrator']) then raise exception 'Administrator required for company export';end if;
 foreach v_table in array array['companies','accounts','fiscal_periods','journals','journal_lines','customers','products','sales_settings','sales_invoices','sales_receipts','sales_credit_notes','pos_sales','sales_schedules','sales_schedule_occurrences','suppliers','stock_items','operation_settings','recipes','operation_events','stock_lots','sales_returns','company_profiles','bank_reconciliations','receipt_attachments','business_documents','cash_flow_reviews','staff_directory','setup_imports','acceptance_runs','acceptance_results','acceptance_issues','audit_events','sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests','cash_flow_requests','setup_requests','acceptance_requests','return_requests'] loop
  v_schema:=case when v_table in ('sales_requests','operation_requests','launch_requests','planning_requests','sales_extra_requests','cash_flow_requests','setup_requests','acceptance_requests','return_requests') then 'cane_private' else 'public' end;
  execute format('select count(*) from %I.%I where %I=$1',v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_count using p_company;
  if v_count>50000 then raise exception 'Company export table limit exceeded; use a managed database backup';end if;
  select 'to_jsonb(t)'||coalesce(string_agg(format(' || jsonb_build_object(%L,t.%I::text)',column_name,column_name),''),'') into v_expr from information_schema.columns where table_schema=v_schema and table_name=v_table and data_type='numeric';
  execute format('select coalesce(jsonb_agg(%s),''[]''::jsonb) from %I.%I t where %I=$1',v_expr,v_schema,v_table,case when v_table='companies' then 'id' else 'company_id' end) into v_rows using p_company;
  v_result:=v_result||jsonb_build_object(v_table,v_rows);
 end loop;
 return jsonb_build_object('format','caneflow-company-v1','company_id',p_company,'schema_version','sales_returns_v6','exported_at',now(),'tables',v_result);
end; $$;
commit;

