# Stock-linked sales returns and refunds

**Sales returns & refunds** is available under the workspace tools menu to administrators, accountants and sales. Finance records returns/corrections; sales has a cost-redacted history and CSV. Development posting remains mandatory. These are commercial accounting records, not approved statutory tax credit notes.

## Staff workflow

1. Select the original posted invoice and the inspected original sold batch for each product. Enter whole returned bottle quantities, limited to that batch's sold quantity less active prior returns. Use separate return records for multiple batches of the same product. The original invoice prices apply, including its original retail/wholesale channel. If staff cannot identify the original batch, resolve its trace before posting; the app does not guess which batch came back.
2. Inspect the goods. Choose **Restock** only for approved usable goods. The server rejects expired goods for restocking. Choose **Discard** for damaged, unsafe or expired goods. Discard never creates usable stock or reverses the original COGS.
3. Enter the actual date, reference and inspection reason. The date must follow the latest stock movement and the invoice's settlements/corrections. Open fiscal periods are required.
4. Review the exact credit and refund. The return reduces the unpaid balance first. Any remaining amount must be a refund **already paid**, with the actual cash/bank/mobile-money method. Confirm before saving. CaneFlow does not initiate an external transfer or collect a payment.
5. Review the immutable history, credit link, stock movement and, for finance, original lot/cost trace. Download the CSV if needed. Sales invoice balances show net collected after refunds; gross original receipts remain visible as source facts.

Example: a GHS 60 invoice with GHS 50 collected has GHS 10 outstanding. Returning one original GHS 20 bottle creates a GHS 20 commercial credit and records the GHS 10 refund already paid. Net collection is GHS 40, credited value GHS 20, and receivables zero. A completely unpaid GHS 20 return records no refund.

Inspect and execute any actual refund outside CaneFlow using approved company procedures before recording it. There is no approval hierarchy, food-safety certification or payment integration. The original sale and its product/stock mappings must exist. Unallocated customer-credit balances and advance-payment refunds are outside this workflow.

## Financial and stock controls

The server locks the company and checks current finance membership before retry lookup. Payload fields are allowlisted; quantities, original product membership, sold limits, credit capacity, exact expected balance/refund, period/environment locks and snapshot capacities are rechecked. An unchanged company/key/payload confirms the same result; a changed payload with the same key is rejected. A failed command leaves no credit, lot, journal or audit fragment.

Every return produces a linked credit journal (debit revenue, credit receivables). A refund produces a separate debit-receivables/credit-money-account journal. Restocked goods additionally debit finished stock and credit COGS at their original sold cost. All records succeed together. Goods enter new return lots retaining original expiry and source-lot links, rather than altering the original sale trace. Partial allocations use cumulative rounded costs so the final returned unit retains the exact original cost remainder. An existing amount allowance cannot be credited twice; overlapping returns require allowance review/correction first.

Corrections must use **Correct** on the return. This reverses its linked credit, recovered stock cost and refund bookkeeping together, with a dated reason. It does not recover money from the customer. Reverse later returns first. Used or cost-adjusted return lots block correction until downstream movements are reversed. Generic credit, movement and refund-journal reversal paths reject these linked facts. Refunded receipts cannot be reversed below the amount already refunded or before active returns.

Current and dated AR, stock valuation, revenue, product contribution and ledger controls include returns/refunds and dated corrections. Restock reduces product COGS; discard retains it. The cash-flow report receives actual refund money movements and still requires the existing reviewed classification process. Reconciliation may flag book drift after a backdated return/refund or correction, as with other postings.

## Privacy, recovery and limits

Return facts and private exact-request history have RLS with direct client grants revoked. Authenticated RPC wrappers use checked private commands. Sales receives prices, quantities and refunds needed for customer work, but not original stock costs or allocations. Other operational roles cannot access the sales API or return command. The PWA does not cache authenticated responses.

Administrator company exports and isolated logical recovery include `sales_returns` and private `return_requests`, with exact monetary strings and foreign-key order. The new export schema requires a matching repository revision. Full hosted Auth/database/Storage restore remains a separate launch gate.

The workspace supports up to 2,000 return records/company and 8,000 new-return request entries, with explicit limits for operations (2,000), lots (3,000) and credits (5,000). Creating a return that would exceed source snapshot capacity fails atomically. Corrections and exact replay remain possible at the new-return capacity boundary; higher volumes need managed reporting/pagination.

Actual staff inspection, refund execution, accountant/statutory approval and production cutover are still outstanding. Delivered tooling does not certify full production launch readiness.

## Verification — 28 December 2026

Migration `20261228185135_sales_returns.sql` is applied to caneflow-dev and aligned with hosted history. 131 unit/database/recovery tests pass, including seven return scenarios covering exact costs, partial/full/unpaid settlement, expiry/discard, inspected multi-batch selection, replay/conflict, allowance overlap, roles/tenants/anonymous denial, posting locks, linked corrections, downstream guards, dated reports, ledger controls and recovery. All 70 desktop/mobile browser checks pass, including the six new return/refund UI cases. The Pages-path production build and static offline-shell check pass.

Hosted transaction-only verification passed the receive/produce/sell cycle, a partially paid return with exact credit/refund, replay, refunded-receipt reversal denial, export, linked correction, full downstream reversal, sales cost redaction and role/anonymous denial. It temporarily used the existing administrator in a fresh synthetic company and rolled back all records and membership changes. Post-check totals are zero returns, private return requests, temporary fixture companies and real-company journals. No disabled test accounts, new Auth identities, invitations, actual business values or external payments were used.

Security, performance and health advisors completed with only the pre-existing Free-plan leaked-password-protection warning. Full staff acceptance and hosted Auth/database/Storage recovery remain outstanding.
