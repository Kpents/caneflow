# Controlled physical stock counts

**Stock counts & adjustments** is available in the workspace tools menu to inventory workers, accountants and administrators. Sales and production cannot request this count-review API. It operates only in the development company; production posting remains locked.

## Count and review workflow

1. An administrator selects the accountant-reviewed expense account for count variances. Its mapping freezes after the first adjustment, even if that adjustment is later reversed.
2. The reporting worker creates a draft, selects existing specific lots and enters physical quantities in each item's base unit. Pieces must be whole; kg/litre quantities support four decimals. Review the displayed book quantities and enter count notes. Up to 40 distinct lots fit one record.
3. Save and review the draft. Only its reporting worker can edit or submit it. Saving captures the server's current book quantity and value; it posts no journal and changes no stock. A stale client quantity is rejected. Reselect changed lots and physically recount before saving another version.
4. Submit the report. Submission freezes its facts. The database rechecks quantities and values. If stock or cost changes while it awaits approval, withdraw the submitted report and perform a fresh count; it cannot overwrite intervening movements.
5. A **different** administrator or accountant reviews the count. Self-approval and self-correction by the reporter/submitter are prohibited in PostgreSQL, including when that person changes roles. Each positive difference requires an explicit reviewed unit cost; none is guessed. Confirm independent review and a reason before approval.
6. Review the posted history, adjustment link and ledger controls. Inventory workers see quantities and outcomes with costs and finance review/correction notes withheld. Finance sees the full review. Quantity CSV exports are spreadsheet-safe; full administrator recovery exports include financial evidence.

Drafts and submitted counts affect no stock or accounting. A no-variance report can be independently signed off without fabricating a zero-value journal. An actual adjustment debits the reviewed variance expense for shortages and credits the appropriate stock control. Found stock debits that stock control and credits variance expense. A mixed report posts balanced exact entries and its stock effects atomically. Shortages use the selected lot's actual remaining cost and final rounding remainder. Found stock receives new linked lots with original expiry and the reviewed value; original source facts are preserved.

Counts must follow the latest stock movement date. Financial adjustments require an open fiscal period, active mapped accounts and current company permissions. Approval rechecks source quantities and values under the company lock. Exact retries return the same result; changed payloads with a reused key fail. Versions prevent stale edits/reviews. No user-editable metadata or hidden button grants authority.

## Corrections and boundaries

Use the count's **Correct** action for a posted adjustment. A different finance reviewer supplies the actual correction date and reason. Used or subsequently cost-adjusted found-stock lots block correction until downstream movements are reversed. The original journal and count remain; a linked inverse journal restores shortages and removes unused found stock. Original approval identity, date and note are retained separately from correction identity/date/note. Generic operation reversal cannot bypass this workflow. Withdraw only draft/submitted counts, with a reason; closed history cannot be edited or deleted.

This is specific-lot counting, not multi-location inventory or unit conversion. Untracked batches require an accountant-approved intake/valuation workflow. Found expired stock cannot become a new usable lot; arrange the appropriate separately reviewed disposal evidence. An adjustment consisting entirely of zero-valued differences is explicitly blocked pending a valuation/nonfinancial movement workflow; no artificial money amount is introduced. Mixed adjustments can retain zero-cost quantity facts alongside genuine financial differences. These limits remain part of the outstanding full-production scope.

The current snapshot supports 200 count records/company, 40 lines/count and the existing operational event/lot capacities. New draft creation and adjustment posting fail before exceeding supported capacities; higher-volume operations require pagination/managed reporting. Private request capacity limits new draft saves; existing review/correction/replay remains available. These are operational limits, not a load-test certificate.

## Database, recovery and validation

Count settings, versioned reports and private replay records use RLS with direct client access revoked. Checked private commands enforce current role, reporter ownership, independent review and transaction integrity; public RPC wrappers are invokers. Finance-only notes and financial line fields are stripped from inventory snapshots. The PWA does not cache authenticated responses.

Administrator company export and isolated logical recovery include inventory count settings, reports, original approval/correction metadata and exact replay facts in foreign-key order. This still does not restore hosted Auth identities, memberships, configuration or private Storage.

Local PostgreSQL tests cover independent posting, self-review/role/tenant/anonymous denials, stale quantities and cost-only changes, original approval preservation, exact replay/conflict, period locks, gain valuation, duplicate/foreign lots, fractional pieces, actor spoofing, zero/no-variance handling, downstream correction guards, dated stock/ledger controls and recovery. Browser checks exercise worker entry/submission, independent priced review, self-review restrictions, server stale-review errors, role gates, CSV and responsive width.

Hosted rollback-only verification uses the existing owner in an isolated synthetic company. It covers mapping, worker draft/replay, cost privacy, finance-role denial, stale submission/recount, self-approval rejection, withdrawal, export and anonymous denial. Independent two-person **posting** is proven in local isolated tests; it is not claimed as a hosted staff test. No additional Auth account or invitation is created. Actual workforce access and acceptance remain outstanding.

## Verification — 28 December 2026

Migrations `20261228232238_stock_counts.sql` and `20261228232828_stock_count_review_history.sql` are applied to caneflow-dev and aligned with hosted history. The latter preserves approval/correction fields separately and redacts finance notes for inventory workers. All 138 unit/database/recovery tests pass, including the seven count cases. All 80 desktop/mobile checks pass; the ten focused count checks also passed after review-history hardening. The Pages-path production build and static offline-shell check pass. An interrupted local browser-server startup was rerun successfully without changing timeouts or assertions.

Hosted checks passed and rolled back after both migrations. No count/settings/private-request records, temporary fixture company or real-company journals remained. Security, performance and health advisors completed with only the existing Free-plan leaked-password-protection warning. No paid service or production-posting approval was introduced.
