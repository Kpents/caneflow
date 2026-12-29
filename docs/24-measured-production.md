# Measured extraction yield and production time

**Measured yield & production time** is available to production workers, accountants and administrators in the workspace tools menu. It adds physical observations to existing development production batches. It does not change stock, recipe consumption, batch costs, allocated expenses or journals. Existing recipe efficiency reporting remains separate.

## Recording a whole-batch run

1. Select an unreversed production batch. Select all its actually consumed raw **kg** items that were cane for this run; leave other ingredients unselected. Staff are responsible for identifying cane correctly. The server derives the selected weight from immutable actual batch consumption, not the current recipe or an editable weight field. Pieces, litres, unrelated items, duplicate inputs and invented quantities cannot substitute for recorded cane consumption.
2. Enter physically measured extracted juice in litres, **before dilution or blending**. No volume is inferred from bottle size, recipe ratios or stock valuation. This observation covers the whole batch. A shared pressing run split across several production batches is outside this workflow; do not copy its complete juice volume onto each batch.
3. Enter actual start/end timestamps in **UTC/Ghana**, with whole seconds. The run must start on the batch date, end later, last at most 24 hours and finish no later than now. Overnight runs are supported within that limit. These are elapsed run times, not employee/labour hours, machine-active stopwatch intervals or shift attendance.
4. Enter a reason and explicitly confirm selected cane, undiluted juice, whole-batch coverage and actual times. Nothing is prefilled with an invented measurement. The server records the worker identity and entry timestamp.

Only positive measured juice for completed production batches is supported. Failed pressing runs without a recorded positive production output, extraction stages/WIP and multi-batch pressing allocations require a separate workflow. No physical density or normative extraction rate is assumed; **litres/kg is not a mass recovery percentage**.

## Revisions, withdrawal and reporting

Revising appends a new row with a reason, version and previous-record link. Original values, worker, entry time and reasons remain immutable. Other authorized production/finance workers may append a reviewed correction; this is not an independent financial approval. Withdrawal appends a withdrawn revision and removes the batch from current measurement totals. A later reviewed reading can be recorded with the next version. Exact retries return the original result, changed retries fail, and stale versions require reload.

Batch reversal preserves all measurement history. New readings are blocked for reversed batches; withdrawing an existing observation remains possible. This annotation workflow may record observations about a closed accounting period because it does not edit any financial or stock fact. Production posting and its period locks are unchanged.

The report selects **batch dates** and uses the latest entered measurement revision. It is a retrospective management report, not a reconstruction of what was known at a historical cutoff. Batches reversed by report end and currently withdrawn measurements are excluded. Missing measurements are counted visibly and never inferred from recipes. Totals cover only measured eligible batches:

- Extraction: sum of measured juice litres ÷ sum of selected actual cane kg.
- Throughput: sum of measured juice litres ÷ sum of recorded elapsed run hours.
- Time: summed run durations; overlapping runs do not become factory shift hours.

Rates use exact fixed-point arithmetic with four-place display rounding. They are weighted from totals, not averages of batch ratios. A CSV exports current included runs, source weight, measured volume, UTC times, elapsed seconds and rates. Individual revisions, withdrawals and recording identities remain available in history. No profitability, payroll, tax or labour-cost allocation is calculated from these observations.

## Security, recovery and limits

Current company membership and production/finance roles are checked in PostgreSQL. Sales and inventory cannot request this API. Direct table access and anonymous RPC execution are revoked; tables have RLS. The snapshot contains quantitative source facts and observations, with no supplier costs, journal IDs or financial amounts. Actor, source weight, new revision number and entry time are derived by the server; clients supply only the expected existing version. Development-only writes remain enforced.

Company exports and isolated logical recovery include measurement revisions, source links and private exact-request history. Foreign keys, exact numeric strings, immutable history and inventory/ledger controls remain checked. This does not replace the outstanding full hosted recovery drill.

The supported snapshot is 2,000 operational events and 6,000 measurement-history rows per company. New readings stop at 4,000 history rows or 8,000 private requests; withdrawal remains available at that boundary. Higher volume requires managed/paginated reporting. No real measurement, location, staff identity or invitation is seeded. Actual staff acceptance and accountant/statutory approval remain outstanding.

## Validation

On 29 December 2026 UTC, migration `20261229062400_production_measurements.sql` is applied/aligned on caneflow-dev. All 165 unit/database/recovery tests, 104 desktop/mobile checks, the Pages-path production build and offline-shell check pass. The eight focused measurement browser checks also pass. An initial cold-start navigation timeout during a simultaneous build was rerun successfully without changing timeouts or assertions.

Hosted rollback-only verification passed production-role entry, exact replay/conflict, stale revision and weight-spoof denial, immutable append-only correction/withdrawal, cost-free snapshots, direct table/role/anonymous denial and recovery export. Source stock value and journal count did not change during measurement commands. No fixture company, observation, request or real-company journal remained. No Auth identity or invitation was created. Security, performance and health advisors completed with only the existing Free-plan leaked-password-protection warning. Logical recovery is proven locally; actual worker acceptance and full hosted recovery remain launch gates.
