# Phase 1 delivery and validation

Historical Phase 1 snapshot. Later work and supplied-logo integration are documented in 09-phase-2-accounting.md and 10-current-validation.md; the logo is no longer missing and Accounting is now an explicit synthetic sandbox.

Validated locally on Windows with Node 24.18.0, npm 11.16.0, Chromium via Playwright. All data is synthetic. Source code lives in this project, which has a local Git repository; no GitHub repository or deployed site was created.

## Implemented
- Research, feature matrix, requirements, architecture, relational blueprint, accounting rules, roadmap, test requirements and operating procedures.
- React/Vite/TypeScript, Tailwind, a shadcn-style Button primitive using Radix/CVA, locally bundled Inter, Lucide and Recharts.
- Responsive sidebar, short-screen scrolling, mobile menu, collapse/expand, hash routes, light/dark preference and planned-module pages.
- Demo indicators, GHS revenue/gross/net/total expenses, cash/bank summary, receivables/payables, revenue/expense and cash charts, flavour sales, stock alerts, production output and yield.
- Date fixture switching, searchable recent transactions, visible-row synthetic CSV download, honest quick-action notice.
- Optional Supabase password sign-in/session/sign-out adapter and a separate empty authenticated workspace. Missing configuration is explicit.
- Static-shell PWA and GitHub Actions Pages configuration with repository base-path handling.

## Actual checks
| Check | Result |
|---|---|
| `npm run build` | Passed: strict TypeScript, Vite production bundle, generated manifest/service worker |
| `npm test` | Passed: 3 tests, period boundaries, case-insensitive search and fixture totals |
| `npm run test:e2e` | Passed: 8 tests across desktop Chromium and mobile Chromium emulation |
| `npm run test:pwa` | Passed: production manifest, service-worker control, offline shell and hash route |
| Dependency install audit after patched overrides | 0 known vulnerabilities reported |
| Screenshot inspection | Desktop light and mobile dark inspected; all four screenshots saved |
| Secret exclusion | `.env.local`, node_modules and npm cache ignored by Git |

Browser checks cover date switching, search, CSV download event, no-op transaction explanation, persisted theme, sidebar collapse, mobile navigation, planned modules, route reload, missing auth configuration, horizontal page overflow and uncaught errors during visual capture. Production offline test uses the built preview, not the Vite development server.

Initial browser checks uncovered a Tailwind `collapse` class collision and decorative text in accessible link names; both corrected. Initial downloads/browser launch required network-enabled execution outside the restricted sandbox. The PWA build dependencies required pinned glob/minimatch overrides to resolve known advisories; the production build passed with those overrides. Review and retire overrides when upstream dependencies incorporate fixes. No authentication/backend or accounting correctness test is claimed.

## Known limits and next review
Official SoCane logo is missing; current leaf and wordmark are temporary. Supabase project, company schema, membership RLS and private Storage are not provisioned. Configured live authentication has not been exercised. All modules after Phase 1 are placeholders. No ledger, stock writes, payroll, statutory rates, tax calculation, PDF report, receipt upload or real company data is present. Cash charts/balances are illustrations and do not reconcile as a set of books; transaction examples are a small sample, not the source of summary totals. Stock and cash-flow illustrations remain static between date selections. No real transaction can be created.

The PWA uses an SVG placeholder icon; production device installation, update UX, full accessibility audit, cross-browser tests and deployed GitHub repository subpath checks remain outstanding. A harmless empty Supabase chunk warning occurs when authentication configuration is absent because the adapter is removed from the demo build. Unit tests cover fixtures, not financial precision; authoritative numeric handling must arrive with Phase 2.

Review the official branding and proposed accounting/valuation policies next. Then provision a separate development Supabase project and implement the approved chart, posting RPCs, RLS role matrix and database integrity tests. Stop here for Phase 1 review.

Screenshots: [desktop light](screenshots/desktop-light.png), [desktop dark](screenshots/desktop-dark.png), [mobile light](screenshots/mobile-light.png), [mobile dark](screenshots/mobile-dark.png).
