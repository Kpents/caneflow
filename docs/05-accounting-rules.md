# Accounting rules and flows — proposed, not executable

Accountant approval is required before Phase 2 posting goes live. No statutory rate or tax computation is defined here. Distinguish transaction date, posting date and settlement date; store UTC timestamps and report local dates using Africa/Accra. GHS is the initial base currency; foreign currency posting deferred until exchange and rounding policy is agreed.

| Event | Proposed debit | Proposed credit | Controls |
|---|---|---|---|
| Credit invoice | Receivable | Revenue, configured tax payable | Approved invoice; tax verification prerequisite |
| Collection | Cash/bank/mobile money | Receivable | Partial allocations cannot exceed available amounts |
| Supplier bill | Material inventory or expense, eligible input tax | Payable | No duplicate receipt capitalization |
| Supplier payment | Payable | Cash/bank/mobile money | Settlement allocations and permissions |
| Material issue | Work in progress | Raw/packaging inventory | Actual lot quantities and valuation |
| Labour/overhead allocation | Work in progress | Approved clearing/absorption accounts | Documented allocation basis; avoid payroll double count |
| Completed batch | Finished inventory | Work in progress | Reconcile actual input and output cost |
| Sale stock release | Cost of goods sold | Finished inventory | Lot/expiry and quantity checks |
| Abnormal waste | Spoilage expense | Inventory or work in progress | Approved reason, quantity and traceability |
| Credit/reversal | Inverse original lines | Inverse original lines | Separate stock return decision; link original |

Posting pipeline: authenticate → authorize company/role → lock period and source → validate open period/document state → resolve approved rules and costs → compute exact lines → ensure balance → insert journal, stock effects, audit and source state atomically → return stable result. Retry with same idempotency key returns original outcome; changed payload is rejected. Concurrent lock/post operations must serialize on shared period rows. No browser write path bypasses these controls.

Drafts may be edited; posting freezes economic facts. Corrections use linked reversals/adjustments in an open period. Period reopening requires authorized approval and audit. Opening balances require approved balanced journal; opening inventory must reconcile without recognizing a second purchase. Bank reconciliation matches records without fabricating entries; unmatched fees require separate authorized journals.

Proposed inventory policy: perpetual moving weighted-average cost per item/location, lot quantities tracked separately. Final valuation policy, normal loss treatment, byproducts and overhead capacity need SoCane approval before Phase 4. Transfers preserve cost; no negative stock initially. Revenue recognition and tax treatment of retail/wholesale, deposits and discounts need accountant validation.

Report rules: trial balance sums posted lines; P&L uses revenue/expense accounts; balance sheet assets equal liabilities plus equity with current profit; cash flow reconciles opening and closing cash, with a documented classification method. AR/AP ageing ties to control accounts; inventory valuation ties to stock control; production WIP ties to batch costs. Add reconciliation checks before releasing each report.
