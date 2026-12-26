# GitHub hosting and continued development

Source repository: [Kpents/caneflow](https://github.com/Kpents/caneflow).

Live GitHub Pages site: [CaneFlow](https://kpents.github.io/caneflow/).

Initial deployment [run 51979561113](https://github.com/Kpents/caneflow/actions/runs/51979561113) passed all validation and deployment jobs. The public dashboard and Accounting route were opened successfully, and the original 4500px logo loaded from `/caneflow/brand/socane-logo.png`.

The user explicitly approved the public repository and public Pages deployment. Source code, the supplied logo, documentation and synthetic fixtures are public. Never commit company financial records or credentials. Live business data remains disconnected.

## Publishing

Pages source is GitHub Actions. A push to `main` runs dependency installation, unit/PostgreSQL tests, desktop/mobile browser tests, production build, and an offline PWA check at the repository subpath. Deployment runs only after those checks pass. Pull requests run validation without deploying. The workflow is `.github/workflows/pages.yml`.

The frontend uses `/caneflow/` as its Vite deployment base and hash routes (for example `/caneflow/#/accounting`). The original logo resolves through `import.meta.env.BASE_URL`. The PWA caches static assets, not authenticated APIs. HTTPS is enforced by the default GitHub Pages domain.

No Supabase credentials are required to publish the current public demo. Future authentication uses repository variables `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` only after the separate development backend is ready. Never use a service-role/secret key in frontend variables. GitHub Pages cannot execute the posting functions; those belong in Supabase.

## Local work

```sh
npm ci
npm run dev
npm test
npm run test:e2e
```

To reproduce Pages locally, set `VITE_BASE_PATH=/caneflow/` in the shell before running `npm run build` and `npm run test:pwa`. The production browser suite uses port 4176 so it does not collide with the regular local preview. Clear that environment override when returning to root-path local development.

Develop changes on focused branches, run relevant checks and use pull requests for review. Merge approved work to `main` to publish. The initial application checkpoint is commit `99fbda4`; the migration remains unapplied to a hosted database. The next accounting work is authenticated company selection and tested RPC integration on a dedicated development Supabase project, followed by concurrency tests and accountant signoff.

To recover a previous frontend version, revert the relevant change through Git and let the workflow redeploy the tested result. Database rollback is a separate operation and must preserve posted financial histories; frontend rollback must not imply destructive database changes.
