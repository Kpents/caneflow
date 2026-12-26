# CaneFlow

Business management by SoCane. Branded application shell and Phase 2 accounting foundation with explicitly synthetic demonstration data.

[Live demo](https://kpents.github.io/caneflow/) · [GitHub repository](https://github.com/Kpents/caneflow) · [Hosting and development workflow](docs/11-github-hosting.md)

```sh
npm ci
npm run dev
```

Optional Supabase settings: copy `.env.example` to `.env.local`. Without them, the public demo works and sign-in clearly reports missing setup. Authenticated mode is an empty workspace, not a functioning accounting system.

```sh
npm run build
npm test
npx playwright install chromium
npm run test:e2e
npm run test:pwa
```

Start with [research](docs/01-research-and-parity.md), [requirements](docs/02-product-requirements.md), [architecture](docs/03-architecture.md), [data model](docs/04-data-model.md), [accounting rules](docs/05-accounting-rules.md), [roadmap](docs/06-roadmap-and-tests.md), [operations](docs/07-operations.md) and [validation](docs/08-validation.md).

The supplied SoCane logo now anchors the app design. Try **Accounting** for the starter chart, exact journal entry, reversals, ledger, trial balance and fiscal period sandbox. Changes are in memory only and reset when leaving that page. The overview dashboard remains independently illustrated.

Read the [Phase 2 implementation](docs/09-phase-2-accounting.md), [brand guidelines](docs/brand-guidelines.md) and [current validation](docs/10-current-validation.md). Database integrity tests execute the actual migration in local PostgreSQL through PGlite. No hosted migration has been applied; a dedicated CaneFlow backend is still outstanding. No real financial data, live company posting, statutory calculations or paid services are included.
