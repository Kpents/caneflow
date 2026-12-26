# Product requirements

CaneFlow provides SoCane, a Ghanaian sugarcane juice manufacturer, one traceable path from material purchase through juice production, sale, collection and financial reporting. Default currency GHS; payments support cash, bank and mobile money. Single company UX initially; every eventual record is tenant scoped.

## Users and acceptance
Administrator manages membership, company configuration and periods. Accountant posts approved finance documents, reconciles and reports. Sales prepares customers, quotations, invoices and collections. Inventory manages material receipts and stock adjustments subject to approval. Production prepares recipes, batches and actual consumption. No user may approve their own sensitive adjustment when separation of duties is configured.

Phase 1 accepts responsive navigation at 390px and desktop, collapsible sidebar, keyboard focus, readable contrast, light/dark theme, date fixture switching, searchable transactions, clearly labelled synthetic data, CSV export and planned-module pages. Auth supports existing Supabase users when configured; a separate public demo never queries company data. Signed-in users see an explicit workspace setup placeholder until authorized business APIs exist. No fake saved transactions.

## Functional requirements
1. Accounting: chart, opening balances, journals, ledger, trial balance, cash/bank/mobile accounts, period locks and reversals.
2. Sales: customers, retail/wholesale prices, quotations, invoices, receipts, credit notes, recurring invoices, POS and partial settlement.
3. Purchasing: suppliers, purchase orders, goods receipts, bills, expenses, attachment permissions and payments.
4. Inventory: material/packaging/finished SKUs, units and conversions, locations, batches, expiry, movements, adjustments and reorder alerts.
5. Manufacturing: versioned recipes, production orders/batches, reserved and actual inputs, output, spoilage, labour/overhead, yield, cost per bottle and profitability.
6. Reports: P&L, balance sheet, cash flow, AR/AP ageing, stock valuation, product margins, budgets, CSV and PDF.
7. Administration: employees, approved payroll, payslips, statutory configuration, audit log, role management and validated imports/exports.

## Constraints and nonfunctional requirements
No paid services without approval. Free tiers are a starting constraint, not a capacity guarantee. Sensitive information must never enter git, synthetic fixtures, static bundles or offline caches. Server validates every financial command; exact database numerics; no client-calculated authoritative totals. Plan supports reproducible builds and recoverable database exports. Accessible controls, reduced motion support, useful errors and mobile tables. Tax and payroll work is blocked on current official GRA/SSNIT sources and qualified accounting review; no statutory calculations in Phase 1.

## Open inputs
Official SoCane logo (not supplied), company legal details, approved opening balances, recipes and units, valuation policy, stock expiry policy, fiscal calendar, user roster, Supabase project and GitHub destination. None blocks synthetic Phase 1. Do not upload real records to development fixtures.
