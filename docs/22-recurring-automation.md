# Automatic recurring drafts

Administrators can open **Recurring invoices** and explicitly enable **Automatic recurring drafts** for the development company. The real company remains unconfigured and disabled. Manual draft generation remains available. Automatic generation never posts an invoice, sends a document, collects payment or changes stock.

The administrator reviews a standing approval covering all active schedules, including future schedule additions and edits, a reason and a limit of 1–10 drafts per check. Saving requires current administrator membership, an exact version and explicit confirmation. Changed retries fail; exact retries return the original result. Pausing remains available when the enable-history capacity is reached. The confirmation must be made again for each policy change.

## Scheduled operation

The native PostgreSQL job `caneflow-recurring-drafts` checks every 15 minutes in UTC. It uses the existing canonical recurring command: current reviewed product prices, schedule anchors, terms, version checks and occurrence uniqueness remain enforced. Each check generates at most one due occurrence per schedule, at most the company's approved limit, at most 50 drafts globally and inspects at most 100 enabled companies ordered by last check. Backlogs therefore catch up over successive checks; this is not a delivery-time guarantee. Existing 1,000 invoice / 5,000 occurrence capacities still apply.

Only the trusted database scheduler can execute the worker. Clients cannot supply a worker identity or company. Each company is locked and its approving administrator's current membership, Auth ban/deletion status and development environment are checked. Lost authority pauses the policy. Any schedule error rolls back that company's entire group of drafts and pauses its policy for review; other companies can continue. Original caller identity is restored. Audits identify the database scheduler and exact generated invoice IDs rather than claiming a person clicked Generate.

The status panel reports the last check, outcome and cumulative generated count. A generation error requires reviewing schedules and capacity before explicitly re-enabling. An unavailable scheduler prevents enabling but does not prevent pausing or manual generation. A saved policy followed by a failed refresh requires reload before another submission.

## Recovery and deployment

Company exports include the policy and private exact-request history. Isolated recovery always restores automation **paused**, advances its version and requires administrator review. Logical recovery still does not restore hosted Auth, memberships or private Storage. Policy tables and private replay records have RLS and direct client access revoked; checked RPCs enforce administrator scope. No authenticated response is added to the PWA cache.

Migration `20261229002544_recurring_draft_automation.sql` is applied and aligned on caneflow-dev. It installs the existing Free-plan native `pg_cron` extension and a SQL-only job: no external endpoint, service key or paid upgrade. See Supabase's [installation](https://supabase.com/docs/guides/cron/install) and [scheduling guide](https://supabase.com/docs/guides/cron/quickstart). Recovery/test databases without this extension skip job installation.

## Verification — 29 December 2026 UTC

All 147 unit/database/recovery tests and 88 desktop/mobile browser checks pass. Tests cover bounded catch-up, due occurrence uniqueness, exact retry/conflict, stale settings, banned/revoked owners, production locks, company-group rollback, private worker/role/tenant/anonymous denial, caller identity restoration, invoice provenance and paused recovery. Local tests simulate scheduler availability; they do not pretend PGlite runs pg_cron.

Hosted rollback-only checks passed using a fresh synthetic company and the existing owner: one draft/occurrence with no journal, retry safety, private worker denial, policy/export evidence, revoked-role pause and anonymous denial. The native job independently ran successfully at **00:30 UTC**. No Auth account or invitation was created; no real-company policy was enabled. The only advisor warning remains existing leaked-password protection. Actual staff acceptance, statutory approval, full hosted recovery and other original-scope features remain launch gates.
