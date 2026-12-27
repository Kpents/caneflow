# CaneFlow persistent development instructions

- Scope: independent SoCane business management application. User reviewed Phase 1 and authorized continued work on Phase 2; integrate the supplied SoCane logo throughout the design.
- Never commit credentials or actual company data. Keep fixtures synthetic and visibly labelled.
- Financial integrity first: exact decimals, balanced journals, immutable posted records, controlled reversals, idempotency, period locks and server-side checks.
- Company scope and role permissions belong in PostgreSQL RLS and command functions. Never rely on hidden UI controls or user-editable metadata.
- Never invent Ghana tax, PAYE or SSNIT rates. Verify current official rules and effective dates before implementing calculations.
- Use React/Vite/TypeScript, Tailwind/shadcn primitives, Supabase and Recharts. No paid dependency without approval.
- Use the supplied original logo at public/brand/socane-logo.png. Primary forest green sampled from its artwork is #215831; cane green #A5D65D, cream surfaces, accessible responsive layouts, restrained motion, light/dark modes and Inter. Preserve the logo artwork.
- Do not imply planned modules work. Public demo and authenticated business workspace must stay separate.
- Run build, Vitest and relevant Playwright checks; add database tests before financial posting. Record actual results and limitations in docs.
- Static PWA caches must never hold authenticated company responses. GitHub Pages is frontend only.
- Source repository is https://github.com/Kpents/caneflow; public Pages URL is https://kpents.github.io/caneflow/. The user explicitly approved public hosting. Main deploys through checks in .github/workflows/pages.yml; focused branches and pull requests are the default for subsequent changes.
- Development backend is caneflow-dev (ewucdiijjuedoxqkjpbg). The user authorized this Free-plan project, the designated administrator invitation and four isolated synthetic test accounts. Those test accounts were disabled after verification; do not reuse them. No paid upgrade is authorized. Use docs/12-connected-accounting.md for current connection boundaries and validation.
- User authorized sales development and staff-maintained business records, supplying https://socanejuicegh.lovable.app/#menu and a price screenshot. The 84 public menu variants start inactive pending review. Do not invent customers, tax treatment, discounts or opening balances. See docs/13-sales-workspace.md. Sales posting must remain development-only until tax and production policies are approved.
- User requested a functioning MVP by Monday 28 December 2026 and explicitly selected an internal staff pilot. Scope is the connected buy/receive → produce → sell/collect → reconcile cycle. See docs/14-monday-staff-pilot.md. Do not imply payroll, tax invoices, full production overhead, backups/restore drills or advanced modules are complete. Operational records remain development-only. No recipes, stock quantities, supplier/customer records or costs may be invented for the company.
