# Production readiness release — 27 December 2026

The requested target is **80% of the full production launch**, beyond Monday’s internal pilot. This release closes several substantial functional gaps. It does **not certify that the full launch has reached 80%**: statutory configuration, real company opening setup, full hosted recovery and staff acceptance are still unresolved. Passing automated tests or counting screens is not a launch-readiness percentage.

The original scope remains [the master brief](00-master-brief.md). This document supersedes the relevant reporting, attachments, orders, costing and recovery exclusions in the earlier pilot guide. Production financial posting stays blocked; all posting workflows below operate in the development company. No company quantities, contacts, costs, opening values or tax rates were fabricated. Staff invitations remain deferred by the user.

## Delivered in this release

| Area | Working behavior | Important boundary |
|---|---|---|
| Dated reporting | Income statement by date range; balance sheet, AR/AP ageing and stock valuation as of end date; dated safe CSV and print/save PDF | Accountants must review opening setup and presentation before official use |
| Connected charts | Monthly revenue/expenses and mapped net cash movement from journals | Chart coordinates are approximate display numbers; tables, tooltips and exports use exact amounts |
| Product contribution | Net invoice revenue, bottles and linked stock cost, including dated reversals and absorbed costs | Gross contribution, not fully allocated product net profit; unassigned ledger revenue/COGS are shown |
| Bank/mobile money reconciliation | Exact signed statement rows, one-to-one ledger matching, outstanding book entries carried forward, immutable finalization, CSV evidence | First opening equals pre-statement book balance; subsequent statements are consecutive. Unmatched statement fees require a separate journal. Backdated book changes flag finalized statements for review |
| Company identity | Versioned legal name, business registration number, address, phone, email and unconfirmed/reported tax-registration status | Saving a profile does not approve taxes, legal identity or production posting |
| Private receipts | Purchase/expense/payment evidence, finance-only bucket RLS, reservation/finish workflow, authenticated downloads and immutable original objects | PDF/PNG/JPEG, 5 MB each, 10 per transaction, 1,000 per company; no malware scanning or retention automation |
| Recovery | Administrator-only consistent company export, exact numeric strings, completed private file bytes, passphrase encryption and isolated logical restore tool | Not a complete Supabase project/Auth backup or hosted disaster-recovery guarantee; no automatic schedule |
| Manufacturing absorption | Reclassify an already recorded labour/overhead expense into a complete unused production lot; absorbed lot and per-bottle cost; costs reach COGS on sale | Allocation is reviewed actual cost, not automatic labour/time/WIP absorption. Reverse downstream use before allocations; reverse allocations before source expense or batch |
| Quotations | Reviewed draft → issue → one invoice draft; customer/product snapshots, exact totals, version and retry controls | Expired or changed-price quotations need a replacement. No tax or external document sending |
| Purchase orders | Draft → issue → full receipt and supplier bill with actual costs/batch/expiry, in one transaction | Full order receipt only; explain cost variance. No partial receiving, stock reservation or approval hierarchy |
| Production orders | Draft → issue → complete planned bottles with actual recipe consumption | Full completion only; recipe changes require a replacement order. Orders do not reserve stock or create WIP |
| Budgets | Versioned income/expense account plans by dates; issue freezes facts; compare against posted ledger activity | Actual minus budget is a signed arithmetic variance, not automatically favourable/unfavourable |

Planning documents and operational transactions use server-side roles, current membership, a company lock, exact decimals, stale-version checks and immutable histories. Issued planning facts cannot be edited. Conversion and its financial/stock effects succeed together or roll back. Exact retry does not duplicate conversion. Cancelling a plan requires a reason; converted plans retain their link even if the underlying transaction is later reversed.

Sales workers can manage quotations and convert them into invoice drafts without reading operational finance data. Production workers can manage production orders and complete controlled production without seeing supplier costs, allocations or financial reports. Administrators/accountants manage purchase orders, budgets, evidence and reconciliation. Only administrators edit company identity and export a recoverable company copy.

## Original checklist: what remains

| Original area | Delivered foundation | Remaining before the complete original scope is finished |
|---|---|---|
| Dashboard | Actual financial metrics, dated charts, inventory attention, recent journals and product contribution | Flavour rollups, dashboard presentation of measured production and quick transaction entry; physical measurement entry/reporting is delivered in [measured production](24-measured-production.md); recipe variance/efficiency is delivered in [manufacturing reporting](17-manufacturing-cashflow.md) |
| Accounting | Double entry, chart, ledger, journals, trial balance, money accounts, periods, reconciliation and manual opening tools | Accountant-approved opening balances and production calendar; reconciliation workflow acceptance with real statements |
| Sales | Customers, products, quotations, development invoices, receipts, cancellation, stock-linked COGS, POS, two price lists, manual and scheduled recurring drafts, commercial credits and inspected batch-linked partial returns/refunds | Approved statutory invoicing/credit notes; automatic drafts are delivered in [recurring automation](22-recurring-automation.md); see [sales completion](16-sales-completion.md) and [returns/refunds](20-sales-returns.md) |
| Purchases | Suppliers, full purchase orders/receipts, bills, expenses, attachments and partial payments | Partial receiving and richer approval workflows beyond the basic original checklist |
| Inventory | Raw/packaging/finished items, lots, expiry, FEFO, opening stock, spoilage, alerts and independently approved specific-lot physical counts | Unit conversions and wholly zero-valued/nonfinancial count adjustments; [storage locations and transfers](23-storage-locations.md) and [controlled counts](21-stock-counts.md) are delivered |
| Manufacturing | Recipes, orders/batches, actual consumption/output, spoilage, reviewed expense allocation and per-bottle costs | WIP, time-driven allocation and complete product net profitability; [measured extraction yield/time](24-measured-production.md) and historical recipe efficiency/variance are delivered |
| Reports | Dated income/BS/ageing/valuation, gross product contribution, budgets, CSV and print PDF | Statutory cash-flow policies/disclosures/finalization and full product net profitability; reviewed classified management cash flow is delivered |
| Payroll/admin | Database roles/audit, basic company details, encrypted company export | Payroll, payslips, verified configurable Ghana statutory deductions, richer employee administration and sign-in/role management; basic administrator-only staff directory and validated master-data CSV import are delivered in [staff setup](18-staff-setup-import.md) |
| Production operations | RLS, exact accounting, rollback tests, private evidence, logical recovery tooling and CI deployment | Separate approved production setup, full hosted Auth/database/Storage restore drill, scheduled backups/retention, signed-in Storage transfer acceptance, multi-user/load/device acceptance and incident ownership |

## Hard launch gates

1. **Business and accountant review:** confirmed legal/tax identity; verified current Ghana tax/payroll treatment and effective dates; approved chart, fiscal periods and opening balances. No rates were guessed and the app does not yet implement statutory tax/payroll calculations.
2. **Staff data and acceptance:** reviewed active products, actual suppliers/customers, recipes, units, stock/expiry and costs. Workers use individual accounts and exercise the cycle on their devices. [Staff acceptance tooling and guide](19-staff-acceptance.md) are delivered, with actual-role results, source trace, issue retests and immutable review; actual worker acceptance remains outstanding. Invitations were explicitly deferred; this release sends none.
3. **Recovery and operations:** approve recovery objectives, retention and support ownership. Run a full isolated hosted restore including Auth configuration, memberships and private storage bytes; test actual signed-in upload/download and capacity. The in-memory PostgreSQL logical drill does not replace this.
4. **Outstanding original features:** decide which remaining features are mandatory for the full production milestone and finish/test them. Remaining scope includes payroll, statutory invoicing and WIP, time-driven expense allocation and complete product profitability. Development POS, commercial credit allowances, inspected batch-linked partial returns/refunds and manual recurring drafts are delivered with their documented boundaries.
5. **Cutover:** reconcile trial balance, inventory, AR/AP and cash statements; obtain business/accountant acceptance before creating/enabling official production books. No environment lock was removed.

The existing Supabase Free-plan warning about [leaked-password protection](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection) remains. Security, performance and health checks completed with no new warnings. No paid upgrade or new infrastructure was introduced.

## Verification

- 91 unit/database/CLI tests pass, executing every migration. Coverage includes historical reversals/AR/AP, absorption and downstream correction guards, exact exports/restoration, reservation/storage RLS, planner conversion/replay, tenant/role isolation and immutable statements.
- 44 desktop/mobile browser checks pass. The production `/caneflow/` build and offline static-shell check pass. Synthetic sessions/API responses are used; disabled hosted test accounts are never reused.
- Hosted SQL checks passed both the existing connected cycle and new planning, absorption, reconciliation, evidence metadata, exact export and role isolation. Fixtures and temporary memberships were rolled back. Metadata/RLS checks are not a claim of an actual file transfer or hosted restore.
- Anonymous hosted API checks denied company export and private file download.
- Hosted development company remained empty of journals/operational records after verification. The private receipt bucket enforces its file-size/type limits.
- Production dependency audit: zero known vulnerabilities at this check; this is a dependency advisory check, not a penetration-test certificate.
- Migrations applied: `20261227164919_launch_readiness.sql` and `20261227165648_planning_scope_hardening.sql`; local filenames match hosted history. The second migration scopes the planning upsert itself against simultaneous cross-company ID collisions.

## Using the new tools

After signing in, use **Planning & finance tools** to choose quotations, purchase orders, production orders, budgets, reconciliation, receipts, company details or recovery. Main workspace buttons retain the core operational cycle.

Start planning documents as drafts, review them, then issue. An issued quotation converts to an invoice **draft** for review. Purchase/production order conversion records the entire actual receipt/output; fill batch codes and expiry first. These actions record facts and do not initiate a payment or send email.

For backup, administrators choose **Recovery & export**, enter and confirm a passphrase of at least 16 characters, and download the `.caneflow` file. Keep the passphrase separately; it is never stored. Finish pending evidence reservations before exporting. After reloading a tab, use **Resume** beside a pending receipt and reselect the original file; its reserved filename, type and size must match. The browser export supports up to 50 MB of completed evidence and 50,000 rows per table.

From the repository root on a trusted maintainer machine:

```sh
npm ci
npm run recovery:drill -- /absolute/path/to/backup.caneflow
```

Use PowerShell 7.1+ and enter the passphrase at the masked prompt. [Read-Host -MaskInput](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.utility/read-host) masks entry and passes its value through standard input; the Node tool never opens an interactive TTY reader. On other systems, use a trusted password manager’s standard-input pipe. PowerShell Read-Host accepts up to 1,022 characters; longer passphrases require a trusted pipe source. Do not put it in arguments, environment variables, logs or GitHub. The command decrypts only in memory, applies the repository migrations to an isolated temporary PGlite PostgreSQL database, creates synthetic identity placeholders for foreign-key validation, restores company records and reports counts/trial balance/inventory controls/evidence-manifest validation. It never connects to or overwrites a hosted project. Nonzero inventory control differences cause a nonzero exit code for review.

Memberships, real Auth identities/credentials, server configuration and other companies are intentionally excluded. Evidence bytes are checked against the manifest but are not uploaded to a hosted Storage service during this drill. A trusted hosted recovery must separately restore those files, explicitly map real identity IDs and apply reviewed memberships; never treat placeholder users as restored sign-in accounts. Recovered company environments default to development. Restoring into a nonempty target or a mismatched schema is rejected.

The end-to-end recovery CLI check decrypts an encrypted synthetic export through its standard-input interface, restores it and exits successfully; an incorrect passphrase exits unsuccessfully without disclosure. This avoids the Windows TTY interaction that stalled embedded PostgreSQL startup.

## WIP and staff orientation update

[Staged WIP and reviewed-minute allocation](25-wip-labour.md) now carry actual material and already recorded expense costs into finished output with controlled corrections and ledger reconciliation. The [role-aware walkthrough](26-app-walkthrough.md) guides staff without creating business records or acceptance results. The [Built comparison](27-built-comparison.md) distinguishes tailored manufacturing from vendor payroll/payment/service breadth. These delivered tools do not replace actual staff acceptance, accountant-approved legal/tax/opening setup or a full hosted recovery exercise; production remains locked.
