# Staff acceptance testing — 28 December 2026

The workspace now provides **Staff acceptance testing** for every company role under Planning & finance tools. See the [worker test guide](staff-acceptance-guide.md). This delivers acceptance tooling, not completed staff acceptance or an automatic 80% production-launch claim.

## Delivered behavior

Administrators create a named run tied to the browser's deployed static bundle and a source-record start date. Each run freezes version 1 of the 12-case checklist: setup, purchase/receive, production, finished stock, sale, collection, reconciliation, exact ledger controls, separate correction and three operational-role permission observations. Run creation never seeds business values, creates accounts, invites workers or posts transactions. Invitations remain deferred.

Workers append passed/failed/blocked attempts with actual device/browser, observations and source links. The database records authenticated identity, current membership role and time; client-supplied actor fields are rejected. Administrators may rehearse other roles, but those proxy attempts cannot satisfy the final required-role gate. Finance reviewers see the full run; other roles see only their permitted cases' results, issues and source pickers. Finance close notes and control amounts are redacted from those roles.

Acceptance requires all 12 latest cases to pass in their actual required roles, with those memberships still current; one desktop and one mobile required-role pass; matching app build; current valid source records; zero ledger/subledger control differences; no open blocker/major issue; and explicit acknowledgement of any open minor issues. The chosen purchase → batch → finished lot → invoice → receipt → finalized statement must form a real trace, including the receipt's matched bank journal line. FEFO allocation must be reviewed; successful unrelated records are insufficient. Exact balances remain decimal strings.

Source and control validity is rechecked on review/closure. Human notes and permission observations remain self-reported; the tracker does not automatically prove that the tester created each transaction, used a physical device or observed every required step. Staff must execute the workflows and honestly document the results. At least one case on each device class is a minimum coverage gate, not a claim that every workflow passed on every device.

Issues retain their original title, details, severity and reporter. Administrator/accountant resolution/reopen is versioned and audited. Resolution captures the current attempt number; the affected case requires a newer staff attempt. Resolving an issue does not turn a failed test into a pass. Results are append-only. Closing accepts or rejects a run immutably and preserves the review checks. Subsequent source corrections can invalidate current checks without rewriting that historical sign-off. Another build or a closed-run retest needs a new run.

The screen downloads its role-visible frozen test guide and a spreadsheet-safe CSV of visible results/issues. Exported notes may contain sensitive business observations, so handle the downloaded files appropriately. No protected responses are added to the PWA cache. The acceptance screen is a separate static chunk, keeping the main bundle below its existing warning threshold.

## Database and recovery

Migration `20261228180109_staff_acceptance.sql` is applied to caneflow-dev and aligned with hosted history. Public run/result/issue tables and private exact-request history enable RLS and revoke direct client grants. Public RPCs are invokers; checked private commands enforce current company roles, field allowlists, company locks, exact retries, stale versions and capacities. Private catalog/evidence/gate/balance helpers are revoked from client execution. No service key, paid service or new Auth identity was introduced.

Limits are 50 runs/company, 500 attempts/run, 100 issues/run, 1,000 source choices/case and 40,000 private request entries/company. Exceeding limits fails explicitly instead of silently truncating evidence. Larger use requires pagination/reporting work.

Administrator company export and isolated logical recovery now include acceptance runs, results, issues and private requests in foreign-key order, using schema version `staff_acceptance_v5`. This does not restore hosted Auth or configure memberships. Existing full hosted recovery and signed-in Storage transfer gates remain.

## Verification

- 124 unit/database/recovery tests pass, executing every migration. New tests exercise a complete locally isolated five-role business cycle and acceptance, administrator rehearsal, failed/blocked/latest attempts, exact replay, actor spoof rejection, role/tenant/anonymous denial, source trace, changed roles/builds, current source revalidation, desktop/mobile coverage, minor acknowledgement, issue retesting, immutable closure and recovery of the evidence.
- All 64 desktop/mobile browser checks pass, including run creation, guide download, rehearsal labels, server rejection of incomplete closure, sales observations/issues/visible CSV, build mismatch, failed-read recovery and responsive width. The production `/caneflow/` build and offline static-shell check pass; CI repeats these release checks.
- Hosted rollback-only rehearsal passed run/result/issue creation, exact replay/conflict, issue stale versions, proxy/incomplete acceptance rejection, role privacy/denial, blocked staff attempts, rejection closure, anonymous denial and export isolation. It temporarily used the existing owner in a fresh synthetic company, then rolled back all records/membership changes. It did not reuse disabled synthetic accounts or simulate five actual hosted staff users.
- Post-check hosted totals are zero acceptance runs/results/issues, zero temporary rehearsal companies, zero real-company journals and one existing real-company membership. No staff results were fabricated.
- Security, performance and health advisors completed with only the pre-existing Free-plan leaked-password-protection warning. Production posting stays locked.

## Remaining launch evidence

Real reviewed setup/opening records, individual worker access when authorized, actual staff/device acceptance, accountant/legal/tax approval, signed-in private file transfers, full isolated hosted restore, operations ownership and the remaining original features are still required. See [production readiness](15-production-readiness.md). The staff-directory/import and acceptance tooling make that work actionable; they do not replace it.
