# Connected development accounting

The dedicated Supabase project is `caneflow-dev` (`ewucdiijjuedoxqkjpbg`), created in the user's selected Free-plan organization. No paid upgrade was enabled and no existing project was modified. The frontend uses only its publishable key; privileged keys are absent from the repository and frontend.

## Routes and data boundaries

- `/` remains the synthetic overview.
- `/accounting` remains an in-memory public sandbox.
- `/workspace` requires Supabase sign-in, loads the user's company memberships and exposes persisted accounting only to administrator/accountant roles. Other roles see a restriction; nonmembers see an access-pending screen. Server checks remain authoritative if the UI is bypassed.

Email-link sign-in is the default; password sign-in remains available for provisioned users. App-requested links use PKCE. Supabase invitations use their supported implicit callback, which is selected at initialization and processed by the SDK before routing to the workspace. No custom token verification is implemented. The hosted root is the auth Site URL, with the exact workspace callback on the redirect allowlist.

The `accounting_snapshot` RPC returns one consistent, authorized snapshot, with all monetary values cast to strings. It fails explicitly above 2,000 journals instead of silently truncating financial data. Audit display is labelled as the latest 200 events; the underlying audit table retains complete history. The UI uses exact BigInt arithmetic for ledger/trial-balance display and calls server RPCs for posting, reversing, period locking and setup. No optimistic client result is treated as a committed posting. Draft posting and reversal keys survive retry within the form. After a successful command, the workspace reads a fresh snapshot.

Administrator/accountant roles may add chart accounts. Only administrators may create or reopen fiscal periods. Accountants may lock periods. Names, types, date ranges, account ownership, precision, balancing, duplicate references and period state are checked by the database. Account creation and period creation append audit events. No tax rates, payroll calculations or real opening balances were introduced.

Private data is fetched with `cache: no-store`; no authenticated response is added to the PWA cache. Sign-out unmounts company data. Browser sessions use the standard Supabase Auth storage and are separate from financial record storage. Textual CSV cells are escaped and neutralized against spreadsheet formula interpretation.

## Applied migrations

1. `20261226171000_accounting_foundation.sql`
2. `20261226171950_connected_accounting.sql`
3. `20261226172039_accounting_foreign_key_indexes.sql`

The first company's initial balances must be zero until approved opening entries are provided. Starter chart and a development-only calendar are for review and are not an approved production accounting policy.

## Verification

- 44 local unit/database tests passed, including actual migration execution in PGlite, snapshot and account/period permissions, callback-mode selection and safe CSV cells.
- 16 desktop/mobile browser regression checks passed.
- Production build and PWA checks use the `/caneflow/` Pages base path.
- `scripts/test-hosted.mjs` passed eight groups of checks using real Supabase Auth and PostgREST against explicitly approved, isolated synthetic accounts. Cases include concurrent idempotent posting, post/period-lock races, concurrent reversal uniqueness, other-tenant denial, sales restrictions, direct membership-write denial, browser posting, reload persistence and sign-out. The actual result is recorded in `hosted-validation.json`.
- The synthetic logins were disabled and their memberships revoked after testing. An already-issued session lost accounting access immediately after membership revocation; a fresh sign-in was also rejected. Results are in `revocation-validation.json`. Synthetic ledger/audit history is retained without rewriting posted entries.

Hosted test fixture credentials were kept outside the repository under the local intermediate-work directory. The optional scripts do not provision users or contain credentials; a trusted operator must supply a newly approved synthetic fixture for later runs. CI runs deterministic local tests, not a secret-bearing live fixture.

## Remaining limits

This is a development environment, not an approved live set of company books. The overview still uses independent fixtures and is not connected to this ledger. Accountant review of the chart, fiscal calendar, opening balances and correction policies remains required. Production backups, restore drills, broader browser coverage and operational access management are still outstanding.

Supabase reports one authentication hardening warning: leaked-password protection is disabled. [Supabase documents that this protection requires Pro or above](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection). No upgrade was made because the project requires zero initial infrastructure costs. Prefer the configured email-link flow for development; reassess authentication hardening before production. New database indexes address the foreign-key coverage findings; unused-index information on a new small dataset does not justify removing integrity/access-path indexes.
