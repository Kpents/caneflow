# Monday 28 December 2026 — internal staff pilot

The user confirmed the Monday target is an **internal staff pilot**, not live customer tax invoicing. The pilot follows one connected cycle: receive ingredients/packaging → record supplier bills/payments → produce a batch → sell available finished stock → collect receipts → reconcile reports. Production company posting remains blocked. No business quantities, recipes, supplier/customer records, opening values or tax rules were invented.

## Included workflows

| Workspace | Pilot behavior |
|---|---|
| Live overview | Connected revenue, expenses, net result, receivables, payables, inventory, low-stock/expiry counts and recent journals |
| Accounting | Chart, exact balanced journals, ledger, trial balance, controlled reversals, fiscal periods and audit history |
| Sales | Reviewed products/customers, invoice drafts, development invoices, partial receipts, cancellation and linked stock/COGS once operational setup is enabled |
| Purchases | Suppliers, received-stock bills, expense bills, partial payments and linked corrections |
| Inventory | Raw/packaging/finished items, base units, reviewed opening stock, actual lots, expiry, minimum-stock alerts and spoilage |
| Production | Versioned recipes per bottle, actual input quantities, recorded output/expiry, material/packaging cost and displayed material cost per bottle |
| Reports | All-recorded income statement, balance sheet, current AR/AP ageing, inventory/AR/AP reconciliation checks, cash-account balances and safe CSV export |

The public `/` dashboard remains synthetic. Sign in and choose **Live overview** for connected company figures. Public module pages lead to sign-in; they never expose company records.

## Staff preparation

1. Administrator provisions each worker's own invited account and company role. An invitation alone does not grant company access. Staff-invitation and role-management screens are not implemented; use trusted administration. Do not share the administrator login.
2. Review the starter chart and open development fiscal periods. Confirm the pilot company has no financial activity before enabling operational stock control. Existing standalone sales cannot silently acquire historical inventory costs; use a clean pilot company if sales have already posted.
3. In **Sales → Account setup**, review receivables, revenue, cash, bank and mobile money accounts. In **Operational setup**, review raw materials, packaging, finished goods, payables, COGS, wastage and opening-stock clearing. Distinct accounts and correct account types are enforced. Operational mappings freeze after the first operation; sales mappings freeze after the first invoice.
4. Review and activate only the product variants needed for the pilot. The 84 imported menu variants remain inactive until staff review.
5. Add actual stock items. Use one consistent base unit per item: kg, litre or piece. Finished goods use whole pieces and link to the correct sales product/size. Unit conversions and multiple locations are outside this pilot. Item kind/unit/product links cannot change once used.
6. Enter **reviewed opening stock** with actual quantities, positive unit costs, batch codes and expiry where applicable. The app credits opening-stock clearing; an accountant must reconcile this against the overall opening journal to avoid entering inventory twice. Alternatively start at zero and record actual received supplier bills.
7. Add suppliers and customers your team is authorized to hold. Enter recipes using reviewed input quantities per one output bottle. No recipe or expiry duration is assumed by the app.
8. Record actual production output and expiry. Recipe consumption is suggested; record actual use and explain differences in notes. Material and packaging inputs are consumed automatically from eligible lots. Labour, overhead allocation and full manufacturing absorption remain later work.
9. Create and post a development invoice, record payment already received and inspect the ledger/report controls. Development documents must not be sent to customers for payment or represented as tax invoices.

## Recording rules

Received supplier bills create inventory and a payable atomically. Expense bills create an expense and payable; record supplier payments separately. These actions record financial facts and never initiate bank/mobile money transfers. Invoice/payment references and batch codes prevent duplicate records; request keys allow exact retry after a lost response. Concurrent commands for a company share the same company lock.

The pilot values stock at its actual lot costs. Consumption selects earliest expiry first, then receipt date and identifier, and excludes future receipts/expired stock. Partial-lot cost is rounded to four decimals; consuming the final quantity takes the entire remaining lot value so rounding cannot strand cost. Remaining quantity and value are constrained; negative stock is rejected. Pieces must be whole. Raw-material quantities and costs support four decimals. Zero-cost stock is not supported in this pilot.

Stock must be recorded chronologically. Backdating before a later stock movement/reversal is rejected; future stock and operational posting dates are rejected. Operational entries require an open fiscal period. Finished stock and COGS posting succeed in the same transaction as invoice posting; insufficient stock rolls back the invoice, number and journals. Before operational setup, existing standalone development sales behavior is retained and visibly labelled. Enable operational setup **before** the full pilot cycle.

Corrections preserve history. Reverse supplier payments before bills. A received lot or production output can only be reversed when its complete original quantity/value remains; reverse downstream sales/consumption first. Sales cancellation restores the exact consumed quantities/costs and reverses COGS, after receipts have been reversed. Reversal of a linked journal through the generic accounting command is blocked. Spoilage can consume expired lots and charges the reviewed wastage account.

Production workers can maintain recipes and record controlled production, without a general journal API or supplier/cost/report access. Inventory workers maintain item records and read quantities/expiry. Administrators/accountants control purchasing, payments, opening stock, spoilage and corrections. Only administrators configure operational accounts. Supplier financial details and lot costs are redacted from stock-role snapshots. Direct client table writes and cross-company access are denied.

## Reports and limits

The business snapshot is one stable database read combining ledger, sales and operations. Reports cover **all recorded entries**, not selectable historical periods. Current AR/AP ageing uses outstanding documents and today's date. Cash balances are not a formal cash-flow statement. Balance-sheet earnings are shown separately from posted equity. Stock, AR and AP are compared with their mapped ledger controls; manual control-account journals can create differences and are explicitly flagged.

The interface fails explicitly above 2,000 operational events, 3,000 lots, 1,000 stock items/suppliers or 500 recipes. Existing ledger/sales limits still apply. No authenticated records are cached for offline use. CSV exports are reports, not complete recoverable backups.

Excluded from Monday: live statutory/tax invoices, payroll, purchase orders/approvals, quotations, recurring invoices, POS, credit notes, wholesale price lists, receipt attachments/private Storage, multiple locations, unit conversions, WIP workflows, labour/overhead allocation, budgets, date-filtered reporting, bank reconciliation and formal cash-flow reporting. These remain on the original roadmap.

Backup/restore procedures exist in the operations guide, but a hosted backup/restore drill and production recovery guarantees remain outstanding. Use the pilot to review workflows; it is not the official live company books. The existing Free-plan leaked-password-protection warning remains; no paid service was enabled.

## Acceptance for Monday

- Each worker can sign in with their own role and can only see permitted company data.
- A reviewed stock receipt produces matching stock value and payable.
- A partial supplier payment reduces the bill balance and the selected money account.
- A reviewed recipe produces the expected lot and records actual consumption and material cost.
- A sales invoice reduces usable finished stock and posts matching COGS, revenue and receivable entries.
- A partial customer receipt reduces receivables. Overselling and overpaying are rejected.
- Corrections preserve originals and restore exact balances; inventory/AR/AP reconcile and the balance sheet difference is zero.
- A failed request can be retried without duplicate stock, invoice or journal entries.
- Staff confirm terminology, units, dates and data entry on the devices they will actually use.

## Verification record

Passed: 72 unit/database tests, 26 desktop/mobile browser checks, the production `/caneflow/` build and the offline public-shell check. Hosted SQL smoke coverage is described below. Worker invitations were explicitly deferred by the user; no new staff accounts were invited.

Automated database tests execute every migration and cover production permissions, hidden internal journal functions, supplier bills and payments, expenses, exact cost conservation, stock-linked invoice rollback, replay, expiry/spoilage, downstream-reversal guards, period locks, stale recipes, variance explanations and tenant isolation. Browser fixtures intercept synthetic sessions/API responses; no disabled hosted test accounts are reused.

Hosted SQL smoke verification ran the actual receive → expense → partial supplier payment → production replay → sale → cancellation → complete reversal cycle under authenticated permissions in an isolated transaction. Stock value was checked at 117 GHS after a synthetic sale, and all ledger balances returned to zero after linked reversals. Production-role snapshots redacted costs/suppliers and denied finance reports. All fixture records were rolled back; no owner-company operational records were created.

Applied migration: `20261227044024_operations_core.sql`. Its local filename matches hosted migration history. Database security/performance/health checks reported no new warnings.

## 27 December readiness update

The [production readiness release](15-production-readiness.md) adds dated reports/charts, bank reconciliation, private receipt attachments, encrypted logical exports and a tested isolated restoration tool, reviewed labour/overhead allocation, quotations, full purchase/production orders, budgets and company details. Its behavior supersedes the corresponding exclusions above. Production posting is still locked; real staff data, statutory review, hosted recovery and acceptance remain outstanding. Staff invitations remain deferred.
