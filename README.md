# CaneFlow

Business management by SoCane. Branded application shell, connected development accounting and a staff-maintained sales workspace.

[Live demo](https://kpents.github.io/caneflow/) · [GitHub repository](https://github.com/Kpents/caneflow) · [Hosting and development workflow](docs/11-github-hosting.md)

```sh
npm ci
npm run dev
```

For local Supabase settings, copy `.env.example` to `.env.local` and use the project URL and frontend publishable key. Without them, the public demo works and sign-in clearly reports missing setup. Never put a secret/service-role key in frontend settings.
The hosted deployment now connects to the isolated `caneflow-dev` backend. Use **Sign in** for company membership and saved development accounting. Public **Accounting** remains a separate in-memory demo. Read [connected accounting and validation](docs/12-connected-accounting.md) for current behavior and limits.

Use **Sales workspace** after sign-in for customer records, reviewed product prices, invoice drafts, development posting and receipts. The public [SoCane menu](https://socanejuicegh.lovable.app/#menu) supplied 84 inactive product variants for staff review; no customers or financial balances were invented. Start with the [sales setup guide](docs/13-sales-workspace.md). Tax calculations and production posting are not enabled.

The [Monday internal staff pilot](docs/14-monday-staff-pilot.md) connects received supplier bills, payments, stock lots/expiry, recipes, actual production, stock-linked sales/COGS and core reports. Sign in for **Live overview**; the public overview remains synthetic. Review sales and operational account mappings before entering the full cycle. Staff supply their own approved quantities, costs and recipes. This is a development pilot, not live tax invoicing or approved company books.

```sh
npm run build
npm test
npx playwright install chromium
npm run test:e2e
npm run test:pwa
```

Start with [research](docs/01-research-and-parity.md), [requirements](docs/02-product-requirements.md), [architecture](docs/03-architecture.md), [data model](docs/04-data-model.md), [accounting rules](docs/05-accounting-rules.md), [roadmap](docs/06-roadmap-and-tests.md), [operations](docs/07-operations.md) and [validation](docs/08-validation.md).

The supplied SoCane logo now anchors the app design. Try **Accounting** for the starter chart, exact journal entry, reversals, ledger, trial balance and fiscal period sandbox. Changes are in memory only and reset when leaving that page. The overview dashboard remains independently illustrated.

Read the [Phase 2 foundation](docs/09-phase-2-accounting.md), [brand guidelines](docs/brand-guidelines.md) and [connected accounting](docs/12-connected-accounting.md). Migrations have been applied to the development backend and tested locally and through hosted Auth/PostgREST. No real financial data, production company books, statutory calculations or paid services are included.

Use [production readiness](docs/15-production-readiness.md) for dated reporting, bank reconciliation, planning documents, absorbed manufacturing costs, private receipts and encrypted logical backup/recovery. **Planning & finance tools** is available after sign-in according to your role. The full production launch remains gated by statutory/opening review, recovery and staff acceptance; this release does not certify 80% launch readiness.

Use **Data setup & import** to prepare reviewed master records with [blank CSV templates](docs/import-templates/README.md). Use **Staff acceptance testing** to record the build-specific connected cycle, role/device results, issues and administrator review. Follow the [worker test guide](docs/staff-acceptance-guide.md); [acceptance controls and validation](docs/19-staff-acceptance.md) explain the checks and their limits. Invitations remain deferred and production posting stays locked.

Use **Sales returns & refunds** for [inspected batch-linked returns, original-cost restocking/discard, commercial credits and refunds already paid](docs/20-sales-returns.md). Finance records and corrects the linked facts; sales has cost-redacted history. The app initiates no external payment and does not issue approved statutory tax credit notes.

Use **Stock counts & adjustments** for [specific-lot physical counts and independent finance approval](docs/21-stock-counts.md). Drafts/submissions change no stock; approved variances retain exact cost and linked correction history. Self-approval is blocked. Location/unit-conversion and zero-valued-only adjustment boundaries are documented in the guide.

Administrators can explicitly enable [automatic recurring drafts](docs/22-recurring-automation.md) from Recurring invoices. Native checks run every 15 minutes with bounded generation, current membership checks, error pausing and exact invoice provenance. Drafts still require staff review and posting; real-company automation remains off until explicitly enabled.

Use **Storage locations & transfers** for [physical lot moves, location-scoped consumption and controlled corrections](docs/23-storage-locations.md). Existing stock stays Unassigned until staff records its actual location. Transfers preserve exact total cost and expiry without creating a journal.

Use **Measured yield & production time** for [whole-batch cane/juice observations, actual UTC run times and immutable revisions](docs/24-measured-production.md). Rates use selected actual cane kg, measured undiluted juice litres and recorded elapsed time. They do not change inventory, financial costs or employee hours.

Use **WIP & labour allocation** for [staged material issue, reviewed recorded-cost allocation by minutes, finished output and controlled corrections](docs/25-wip-labour.md). Use **Start walkthrough** after selecting a company for [role-specific orientation](docs/26-app-walkthrough.md). See the [evidence-based Built comparison](docs/27-built-comparison.md) for scope overlap, unverified vendor manufacturing behavior and remaining launch gaps. Production posting stays locked.
