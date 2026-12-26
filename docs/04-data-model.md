# Database blueprint — design only

No business migration is deployed in Phase 1. All tables below require UUID primary keys, company_id foreign key, timestamps and actor attribution; use composite foreign keys including company_id to reject cross-company relationships. Money numeric(20,4), quantities numeric(20,6), currency ISO code. Never use floats for authoritative amounts. Choose reporting rounding policy with accountant; enforce overflow and currency precision.

| Aggregate | Entities and relationships |
|---|---|
| Tenant | companies → memberships(user_id → auth.users, role); unique(company_id,user_id) |
| Finance | companies → accounts(code unique per company, type, parent_id); fiscal_periods(start,end,locked_at); journals(period_id, source_type, source_id, idempotency_key, state, reversal_of); journal_lines(journal_id,account_id,debit,credit,currency) |
| Sales | parties(kind customer/supplier/both) → quotations → invoices → invoice_lines(product_id,tax_rule_version); credit_notes(invoice_id); receipts → allocations(invoice_id,amount); recurring_templates |
| Procurement | parties → purchase_orders → goods_receipts; supplier_bills → bill_lines; payments → allocations; expenses → attachment_links |
| Inventory | products(kind raw/packaging/finished, unit_id, reorder_point); units and conversions; locations; lots(product_id,expiry); movements(product_id,lot_id,location_id,quantity,unit_cost,source_id,journal_id) |
| Production | recipe_versions → recipe_inputs; production_orders → batches(recipe_version_id); batch_consumption → movements; batch_output → lots; allocations(labour/overhead); waste_events |
| Payroll | employees → payroll_runs(period,status) → payroll_lines(rule_version_id); statutory_rule_versions(effective_from,to,source,approved_by); payslip attachments |
| Reporting | budgets → budget_lines(account_id,period_id); reports use posted ledger views, inventory subledger and allocation facts |
| Governance | audit_events(actor,request_id,entity,before,after); attachments(storage_path,media_type,owner); import_jobs → validation_errors; reconciliation_sessions → statement_lines → matches |

Constraints: unique(company_id,idempotency_key) on posting commands; unique company/source posting identity. Debits/credits nonnegative; each line has exactly one positive side; posted journals have >=2 lines and equal totals enforced by transactional posting routine plus deferred constraint checks. Nonoverlapping fiscal periods and effective rule versions. Stock mutation uses locks to prevent oversell; reversal references original and is unique where full reversal is required. No delete/update permissions on posted journal/stock history. Membership role cannot be self-escalated.

```mermaid
erDiagram
 COMPANIES ||--o{ MEMBERSHIPS : authorizes
 COMPANIES ||--o{ ACCOUNTS : owns
 FISCAL_PERIODS ||--o{ JOURNALS : contains
 JOURNALS ||--|{ JOURNAL_LINES : balances
 ACCOUNTS ||--o{ JOURNAL_LINES : classifies
 PARTIES ||--o{ INVOICES : owes
 INVOICES ||--|{ INVOICE_LINES : itemizes
 PRODUCTS ||--o{ LOTS : tracks
 LOTS ||--o{ MOVEMENTS : changes
 RECIPE_VERSIONS ||--|{ RECIPE_INPUTS : requires
 RECIPE_VERSIONS ||--o{ BATCHES : produces
 BATCHES ||--o{ MOVEMENTS : consumes
```

RLS matrix: all authorized roles can read only necessary tenant data. Sales cannot read payroll; production/inventory cannot read employee pay. Accountant can post authorized finance commands; admin configures membership but cannot rewrite ledger history. Production confirms outputs; inventory approves adjustments within authority. Test each read/write/execute permission for anonymous, nonmember, member of another company and each role. Private Storage bucket policies mirror company membership plus attachment ownership; use short-lived signed URLs. Deny by default until tested.
