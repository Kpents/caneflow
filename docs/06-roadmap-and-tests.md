# Roadmap and validation

| Phase | Deliverable | Exit gate |
|---|---|---|
| 1 | Docs, brand shell, demo dashboard, auth adapter, PWA and CI | Build, unit and responsive browser checks; explicit limitations |
| 2 | Migrations, RLS, chart, journals and periods | Exact arithmetic, concurrent idempotency, reversal, locks and tenant isolation tests |
| 3 | Customers, invoices, purchasing and payments | Partial settlements, duplicate prevention, approved tax configuration and ledger ties |
| 4 | Stock, recipes and batches | Unit conversions, cost conservation, expiry, oversell races and inventory/WIP reconciliation |
| 5 | Reports and bank matching | Golden ledger fixtures reconcile every statement and export |
| 6 | Employees, payroll and administration | Verified current statutory sources, effective dates, payroll approvals and restricted payslips |
| 7 | Hardening, restore exercise, deployment | Role matrix, security review, accessibility, recovery and accountant signoff |

Automated requirements: Vitest for exact-money domain rules in Phase 2 onward; property-style balanced journal and reversal tests; database integration/pgTAP tests against local Supabase for RLS, RPC grants, locks and atomicity. Browser tests cover demo routing, filters, exports, mobile nav, dark mode, unavailable modules and signed-out auth states. Configured auth requires a separate test Supabase project and synthetic users; never run financial tests against production.

Phase 1 unit tests validate fixture period/search isolation. Playwright checks desktop/mobile shell, demo indicator, filters, export, module placeholders and unconfigured login. CI installs dependencies with lockfile, type-checks/builds, runs unit/browser checks before Pages upload. See 08-validation.md for actual run outcomes; requirements do not imply tests have passed.

Stop at Phase 1 for review. Recommended next step is accountant-reviewed chart and ledger RPC design plus Supabase RLS migrations, not more dashboard fixtures.
