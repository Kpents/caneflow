-- Scope the write itself, including a simultaneous cross-company ID collision.
begin;
create or replace function cane_private.planning_command(p_company uuid,p_key uuid,p_command jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare v_id uuid:=(p_command->>'id')::uuid;v_kind text:=p_command->>'kind';v_action text:=p_command->>'action';d public.business_documents;old_req cane_private.planning_requests;
 v_date date;v_until date;v_party uuid;v_party_snapshot jsonb;v_recipe public.recipes;v_product public.products;v_item public.stock_items;
 v_line jsonb;v_lines jsonb:='[]';v_total numeric:=0;v_qty numeric;v_cost numeric;v_quantity numeric;v_seen uuid[]:='{}';v_result uuid;v_account public.accounts;v_command jsonb;v_changed integer;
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
   on conflict(id) do update set reference=excluded.reference,date=excluded.date,valid_until=excluded.valid_until,party_id=excluded.party_id,party_snapshot=excluded.party_snapshot,recipe_id=excluded.recipe_id,recipe_snapshot=excluded.recipe_snapshot,quantity=excluded.quantity,lines=excluded.lines,total=excluded.total,notes=excluded.notes,version=business_documents.version+1 where business_documents.company_id=p_company;
  get diagnostics v_changed=row_count;if v_changed<>1 then raise exception 'Document ID unavailable';end if;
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

commit;
