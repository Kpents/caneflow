# Current validation — SoCane branding and accounting foundation

This records the earlier foundation checkpoint. See 12-connected-accounting.md for the subsequent hosted-backend validation and current limits.

The original logo has been incorporated without altering the image file. Its forest green anchors navigation and primary actions; cane green marks the active section. The logo appears in the sidebar, top bar, sign-in, module placeholders, footer, favicon and PWA manifest. Light/dark desktop and mobile screenshots are saved under `docs/screenshots`.

| Check | Result |
|---|---|
| `npm run build` | Passed: TypeScript and production/PWA bundle |
| `npm test` | 36 passed across demo fixtures, exact ledger operations and PostgreSQL integration |
| `npm run test:e2e` | 16 passed across desktop Chromium and mobile Chromium emulation |
| `npm run test:pwa` | Passed: production shell, manifest, offline route and original-logo loading |
| Dependency lock refresh | Reported 0 known vulnerabilities |

Database tests run the migration directly in PGlite. They cover balance and precision, atomic failure rollback, normalized unique references, idempotency, no cross-tenant accounts, role-based read/posting access, anonymous denial, direct-write denial, immutable journal/line/audit records, reversal behavior including inactive historical accounts, fiscal locks, administrator-only reopening, period overlap and date preservation. Amounts at the numeric(20,4) upper boundary survive round trips as exact decimal strings.

Browser checks cover chart search/type filter, journal validation and posting, linked reversals, locked-period rejection, audit trail, trial balance CSV download, ledger running balance, original image loading, responsive dialogs, persisted dark mode, mobile navigation and planned-module labeling. A mobile issue caused an offscreen accessible table label to expand the layout viewport; containing the table's positioned content fixed the dialog alignment and touch target failure. Tests assert the journal dialog remains inside the viewport. Screenshots were visually checked for desktop overview/accounting/sign-in and mobile journal layout.

No financial business data has been uploaded. No remote Supabase schema was altered, no Supabase project was created and no paid service was enabled. The migration remains local for review. Authenticated company selection, hosted database/RLS/RPC integration, multi-connection concurrency tests, Supabase advisors, statutory verification and accountant signoff remain outstanding. The public sandbox is not a live accounting system; its changes reset on navigation or refresh.

GitHub Actions also passed these tests on Ubuntu and deployed the frontend to https://kpents.github.io/caneflow/. The production PWA suite now validates the exact repository subpath. The hosted overview, Accounting route and original logo were verified in a browser; see 11-github-hosting.md.

Previews: [overview](screenshots/desktop-light.png), [accounting](screenshots/desktop-accounting.png), [sign-in](screenshots/desktop-signin.png), [mobile accounting](screenshots/mobile-accounting.png), [mobile journal](screenshots/mobile-journal.png).

Read [Phase 2 implementation and remaining work](09-phase-2-accounting.md) and [brand guidelines](brand-guidelines.md) before continuing.
