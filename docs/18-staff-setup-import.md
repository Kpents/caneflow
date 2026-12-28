# Staff setup and validated imports — 28 December 2026

The business workspace now has **Data setup & import** under Planning & finance tools. It provides a setup checklist, six header-only UTF-8 CSV templates, editable exports of current records, local/server validation, a review preview, explicit confirmation, atomic commits and import history. See the [staff preparation guide and blank templates](import-templates/README.md).

## Delivered scope

Products/retail/optional wholesale prices, customers, suppliers, stock items and recipes are available to administrators/accountants. The administrator-only staff directory records staff code, name, job description, business email/phone, optional start date and active flag. It does not create Auth users, grant membership roles, send invitations or calculate pay. Accountants do not receive staff rows or staff-import filenames/history. Other operational roles cannot request setup snapshots or imports.

The checklist shows present/active record counts, mappings, profile presence, open period count, opening-stock event count and membership count with links to existing tools. Presence is explicitly distinct from business review or launch approval. Real records, active product approval, recipe standards, stock/costs and accountant-approved opening balances remain staff work; none were invented for SoCane.

## Import controls

- Exact template headers; UTF-8 BOM/CRLF, quoted commas, escaped quotes and embedded newlines; strict malformed-field rejection and row-level errors. Files are limited to 200 data records / 500 KB. Grouped recipe records use one input per CSV record and a maximum of 40 inputs per recipe.
- Decimal amounts remain strings; active flags, IDs, versions, size, dates, contact formats and relationships are validated. Phones remain strings. Spreadsheet-safe exports neutralize formula-like text and support the documented escape round trip. Spreadsheet applications must keep phone columns as text.
- Creates use generated stable UUIDs/version 0. Updates require exported IDs/versions. There is no implicit merge by SKU, staff code or contact name/email; ambiguous duplicates are rejected. Optional blank fields clear values; active=false deactivates. Imports never delete records.
- Stock-product and recipe-input/output relationships are resolved by company-scoped SKU. Existing canonical metadata command functions still enforce used-item restrictions, active references, exact price constraints and stale versions. Only permitted dataset fields/actions are accepted; financial posting, payroll and membership fields are excluded.
- Server preview applies canonical rules inside a subtransaction, collects issues, then rolls the whole preview back. It leaves no source records, versions, requests or audit facts. Commit repeats the checks under the company lock and saves the complete batch, audit and private exact-request replay record together. One failed record rolls back the complete batch.
- Replay requires the exact company/key/payload after current-role checks. Successful history carries an import UUID for network-outcome checks. Stale versions prevent replaying an old update as a new edit. After refresh loses the preview key, check history and export current records first.
- Dataset capacity is checked before a preview/commit can leave data beyond the existing snapshot limits: 1,000 products/customers/suppliers/items, 500 recipes, 2,000 staff records and 2,000 import-history entries per company. Larger workloads need pagination, not silent truncation.

Successful normalized requests are retained privately for audit/recovery. Source files are parsed in browser memory and are not saved as original CSV uploads. Protected responses are not added to the PWA cache. The import screen is a separate static code chunk; the main app remains below the build warning threshold without raising its limit.

## Database and recovery

Migration `20261228171512_staff_setup_import.sql` is applied to caneflow-dev and aligned with hosted migration history. New staff/history/request tables have RLS and revoked direct client grants. Public RPC wrappers are invokers; checked private functions enforce current company membership, finance/admin roles and company locks. The row helper is revoked from client execution. No service key, new account/invitation or paid service was introduced.

Administrator company export and isolated recovery include staff directory, import history and private request records. Matching schema is still required. Staff-directory entries restore as business contacts, not Auth users or memberships; full hosted Auth/database/Storage recovery remains a launch gate.

## Verification

- 118 unit/database/recovery/CSV tests pass: full preview rollback including source request/audit tables, atomic bad-batch rollback, exact retry, stale updates, duplicate/foreign IDs, field/action rejection, capacity controls, SKU-linked recipes, staff privacy/access separation and exact recovery.
- 58 desktop/mobile browser checks pass, including header-only template download, synthetic staff CSV upload, server/local errors, disabled commit before review, committed history/reload, role gates and responsive width.
- Production Pages build succeeds. The static offline-shell test passes locally and is required in CI. Existing financial controls retain their regression coverage.
- Hosted transaction-only checks passed valid preview/no-write, atomic rejection, exact replay, product/item/recipe links, staff preview/commit, accountant staff privacy, anonymous denial, exact export and zero Auth/journal creation. All fixtures and temporary memberships were rolled back. The real development company remains unpopulated by these tests.
- Recovery tests that rebuild all repository migrations now have a 30-second per-test limit instead of the generic five seconds; assertions and failure conditions are unchanged. A local run spanning a large clock jump was rerun; subsequent runs passed. No timeout changes were used to suppress data-integrity failures.
- Security, performance and health advisors retain only the pre-existing Free-plan leaked-password-protection warning. Production posting remains locked.

## What makes the next readiness step real

The tools are ready for worker-maintained data. Import actual reviewed files, verify active products/contacts/recipes/units, enter opening stock through its existing controlled workflow, and have the accountant approve identity, periods and opening balances. Then run the connected acceptance cycle on staff devices. Individual invitations remain deferred by the user. Populated data and successful staff acceptance—not this feature count alone—are needed before raising the full-production readiness assessment to 80%.

Payroll/statutory calculations, richer employee administration, account/role management, hosted recovery/operations evidence and other remaining scope are listed in [production readiness](15-production-readiness.md).
