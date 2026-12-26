# Architecture

React + Vite + strict TypeScript SPA; Tailwind CSS, a local shadcn-style Button (Radix Slot/CVA), Lucide icons and Recharts. Inter is bundled locally. HashRouter avoids server rewrite dependencies on GitHub Pages. Vite base is configurable for repository subpaths. PWA caches static assets only; never cache authenticated API responses or attachments. No offline financial writes. Update registration is prompt-based; current UI does not implement a dedicated update prompt.

```mermaid
flowchart LR
  UI[React shell] --> Demo[Explicit synthetic fixtures]
  UI --> Auth[Supabase Auth]
  UI -. future authorized queries .-> DB[PostgreSQL + RLS]
  UI -. future commands .-> RPC[Transactional posting functions]
  RPC --> DB
  DB --> Audit[Immutable audit history]
  UI -. future signed attachments .-> Storage[Private Supabase Storage]
```

Demo is a public presentation mode independent of authentication. Business mode requires Supabase authentication and, later, company membership authorization. Phase 1 business mode contains no business tables or queries. It must not be described as production authentication/authorization validation.

Future backend: expose approved read models and narrow transactional RPCs; revoke direct mutation of posted finance tables. Every command checks auth.uid(), company membership, role, state transition, period and idempotency. RLS protects reads and writes even if UI is bypassed. Never trust user-editable user_metadata for authorization. Security-definer functions must set an empty search_path, fully qualify relations and have explicit execute grants.

Frontend structure: components/ui for small accessible primitives, lib for demo/auth adapters, App for current routes. Split future domain modules into features/accounting, sales, procurement, inventory, manufacturing, reports and administration as they become functional. Separate demo fixtures from service adapters. Numeric values returned by PostgreSQL remain decimal strings; introduce an audited decimal library for business calculations before Phase 2.

Reference APIs: [Supabase password auth](https://supabase.com/docs/reference/javascript/auth-signinwithpassword), [RLS](https://supabase.com/docs/guides/database/postgres/row-level-security), [Vite Pages deployment](https://vite.dev/guide/static-deploy.html). No privileged keys in frontend or GitHub variables.
