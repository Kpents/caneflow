# Storage locations and controlled transfers

Use **Storage locations & transfers** in the workspace tools menu. Administrators manage actual location codes/names and active status. Inventory workers and finance can record physical transfers and their corrections. Sales and production can select transaction locations but cannot read this inventory transfer API. Company permissions and development-only changes are enforced in PostgreSQL.

Existing lots remain **Unassigned**: migration does not guess their physical location. Creating a location moves no stock. Staff must physically verify and record moves from Unassigned into actual locations. Unassigned remains an explicit transaction choice; older clients also default to this scope and cannot consume stock from named locations.

## Staff workflow

1. An administrator adds reviewed locations, with unique uppercase codes and clear names. Creating or editing a location records versioned request/audit evidence. Move all remaining stock before deactivating a location. Deactivated names and historical links remain available.
2. Review **Stock by location**, select a lot, and choose **Transfer**. Enter the actual date, a unique reference, quantity in its existing base unit, destination and new unique destination batch code. Verify physical movement, unchanged expiry and the reason before confirmation.
3. The server checks the selected source location and expected remaining quantity under the company lock. Quantity cannot exceed the source; pieces must be whole. Decimal quantities support four places. Partial transfers allocate the source's actual remaining value proportionally, with its final rounding remainder travelling with the final quantity.
4. Review the source and linked destination lot. The destination retains original receipt date, expiry, item and source-lot provenance; its movement event retains the transfer date. Total company quantity and cost are unchanged. Transfers create **no financial journal**, including zero-cost lots. Expired lots can be physically moved but retain expiry and cannot be sold/produced as usable stock.
5. Use **Correct** only after verifying the physical inverse move. The destination must be entirely unused and cost-unchanged. Reverse downstream moves/consumption first. Correction restores the exact source quantity/cost, empties the destination and retains dated immutable original/correction facts. Generic journal/operation reversal cannot bypass this workflow.

Transfers and corrections must follow the latest stock movement date, use actual nonfuture dates and an open fiscal period. Correcting a transfer does not issue a journal reversal. Dated financial stock reporting includes each transfer only between its movement and correction dates, so stock quantities remain coherent before and after correction.

## Transaction location scope

- Received bills and opening stock assign all inbound lines to the selected location. Purchase-order conversion preserves its chosen receipt location.
- Production and production-order completion consume FEFO inputs **only within the selected location** and place their finished output there. Transfer required inputs into that work area first, then move finished output to storage as physically appropriate. Different input/output locations per line are not implemented.
- Invoice posting and POS consume finished stock only from the selected sale location. Insufficient unexpired stock there fails atomically; they never fall back across stores. Drafts and recurring schedules reserve no stock.
- Inspected customer returns restock into the explicitly selected return location, preserving original expiry and sold-cost trace. Independently approved counted gains stay in the counted source lot's location. Inventory count screens label locations. Corrections preserve original source provenance.

The location stock CSV is spreadsheet-safe. Inventory workers receive quantities and history without costs; finance receives exact cost values. Location names may be edited with a new version; movement links continue to identify the same location. The feature supports 50 named locations/company, one specific source lot/transfer, and the existing 2,000 event / 3,000 lot snapshot capacities. Empty historical destination lots are retained, not merged or deleted. Request-history capacity blocks new commands while retaining transfer correction. No reservations, transit/dispatch/receiving approval state, transport fees, intercompany transfers or unit conversions are introduced.

## Recovery, verification and launch boundary

Company recovery exports include locations, lot location/source links, nonfinancial events/correction metadata and private exact-retry records in dependency order. Logical recovery checks quantity/value and ledger controls. It still does not replace a hosted Auth/database/Storage disaster-recovery drill. The PWA caches no authenticated responses.

Automated database tests exercise partial/chained moves, cost conservation, no-journal and zero-cost handling, expiry, exact replay/conflict, stale source rejection, source/location/role/tenant/anonymous checks, occupied deactivation, locked periods, location-scoped production/invoice/POS consumption, purchase-order receipt scope, returned/count-found stock location, immutable history, downstream correction guards, dated reports and isolated recovery. Browser coverage exercises inventory transfer/correction/CSV, administrator versioned location edits, role denial, stale retries and saved-but-refresh-failed handling on desktop and mobile.

Migration `20261229012226_storage_locations_transfers.sql` is applied/aligned on caneflow-dev. On 29 December 2026 UTC, all 155 unit/database/recovery tests, 96 desktop/mobile browser checks, the Pages-path production build and offline-shell check passed. Hosted rollback-only checks passed for exact transfer/correction, retry/conflict, stale quantity, chained downstream protection, cost privacy, role/anonymous denial and export. No fixture location, lot, operation, request or real-company journal remained. Advisors completed with only the existing Free-plan leaked-password-protection warning. No actual location, staff account, invitation or business transaction is seeded. Production posting remains locked; actual staff acceptance and the other full-launch gates remain outstanding.
