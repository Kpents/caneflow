# Work in progress and reviewed labour allocation

Use **WIP & labour allocation** for staged manufacturing in the development workspace. Production workers and finance can issue actual materials and complete a job. Finance manages cost pools, cost allocation and corrections; only an administrator configures the WIP asset. No production posting gate or staff invitation policy is changed.

## Ledger-backed lifecycle

1. Create an accountant-reviewed **dedicated WIP Asset** in Accounting. Configure it in the WIP tool after operational setup. It must be active, distinct from raw/packaging/finished stock, receivables and money accounts, and start with a reviewed zero balance. Mapping freezes after the first job.
2. Start a job using a current active recipe, planned whole-bottle output and one actual production location. Recipe quantities are editable starting estimates; verify the actual issued quantity of each input. The server consumes eligible FEFO stock only in that location. It debits WIP and credits the actual raw/packaging stock costs. No finished lot is created yet.
3. Record labour/overhead costs as an ordinary actual expense bill first, with its evidence. Finance creates one immutable cost pool from the bill's **remaining unallocated cost**, selecting labour/overhead and reviewed total allocation minutes. Existing prior allocations are deducted. This reserves that remainder from the legacy finished-lot allocator; it creates no new expense or payment.
4. Allocate actual reviewed job minutes from the pool to an open job. Debit WIP; credit the original expense account. Cost is derived from cumulative minutes and recorded pool cost, with the final rounding remainder preserved. Total minutes/cost cannot exceed the reviewed pool. Use approved labour/time evidence; measured elapsed production time is not automatically employee time or wages. No payroll/tax rate is invented.
5. After required cost review, complete the entire job with actual whole-bottle output, batch reference/code and expiry. Debit finished stock; credit the job's WIP value. Its new finished lot includes material and allocated costs and retains recipe, input, location and source trace. Materials are **not consumed twice**. Costs reach COGS when this lot is sold.

For example, four units of material value plus three units of allocated recorded labour become seven units of WIP. Completion moves seven to finished stock and clears WIP. This is an explanatory arithmetic example, not company data or a proposed cost rate.

Direct one-step production and issued production-order completion remain alternative workflows. Do not record both a direct batch and a WIP completion for the same physical output. WIP currently supports one recipe/location and one full completion per active job, with re-completion only after linked reopening. Partial completion, per-input locations, partial material returns, scheduling and employee-level timesheets are not implemented.

## Corrections and failed work

- **Reopen completed output:** Finance must first reverse downstream sales/transfers and any later finished-lot allocations. The finished lot must be completely unused and cost-unchanged. The linked inverse journal empties it and restores WIP; originally issued materials stay in the job. A fresh completion gets a new lot and event; original history remains.
- **Correct a WIP allocation:** Job must be open. Correct the latest active use of that cost pool first, even when it belongs to another job. Its inverse journal restores the expense and releases the corresponding minutes/cost, preserving exact cumulative rounding. A completed job must be reopened first.
- **Cancel and physically restore inputs:** Only for an open job whose materials were actually restored. Correct every active WIP allocation first. The inverse material journal and exact original source-lot quantities/costs are retained. Original expiry is preserved, including if those restored materials are now expired.
- **Write off failed/spoiled WIP:** Finance posts the whole job value to the configured waste expense and clears WIP. It does not manufacture finished stock or pretend inputs returned. A linked reopening reverses that write-off into WIP without creating stock. Partial WIP write-off is outside this workflow.

Generic operation/journal shortcuts cannot bypass the linked WIP corrections. Source expense reversal remains blocked while any active allocation uses it. Location deactivation is blocked by on-hand stock or open WIP. Reactivate a historical location before completing reopened work there if necessary.

Every financial action checks current membership, development environment, exact version/retry, actual nonfuture stock date, active accounts, open fiscal period and a confirmed review reason under the company lock. Failed posting rolls back stock, job, journal and request together. No external payment is initiated.

## Controls, reporting and recovery

The finance view reconciles the sum of open-job material/allocated values to the dedicated WIP ledger. Differences block WIP financial posting until finance reconciles them. Do not bury unrelated manual adjustments in the WIP control account. Physical stock valuation continues to reconcile raw, packaging and finished lots separately; balance-sheet reporting includes the separate WIP asset.

Completion retains issued-material trace for source inspection, marked as trace-only so historical physical stock reports subtract those inputs once at issue, not again at completion. Original events, journals, linked inverses, recipe revision and actual inputs remain available. Production workers receive quantities/states without cost pools, allocation amounts or finance controls.

Encrypted company exports and isolated logical recovery include WIP settings, jobs, immutable cost pools and private exact requests in dependency order. Recovery checks both inventory and the open-job/WIP ledger control. This remains a logical drill, not a full hosted Auth/database/Storage restore.

Supported limits remain 2,000 operational events, 3,000 lots and 1,000 WIP jobs/cost pools per company. New starts/pools/allocations stop at 8,000 private WIP requests; completion/correction/cancellation remain available subject to existing financial/snapshot capacities. Larger operations require managed reporting and pagination. No actual account, cost, employee time or stock is seeded.

## Validation

Migration `20261229134148_wip_labour.sql` is applied/aligned on caneflow-dev. Validation passed: 173 unit/database/recovery tests, 118 desktop/mobile browser checks, Pages build and offline-shell check. Hosted rollback-only verification covered material issue, exact replay/conflict, recorded expense/minute allocation, completed output, reopening, allocation correction, write-off/reopening, physical cancellation, production cost privacy, direct table denial and export. Original stock and zero WIP reconciled, Auth count stayed unchanged and all synthetic fixtures rolled back. Post-DDL security/performance/health checks completed with only the existing Free-plan leaked-password-protection warning; no paid upgrade was performed.
