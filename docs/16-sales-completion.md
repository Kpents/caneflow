# Sales completion tranche — 28 December 2026

This release adds development-only POS, two price lists, recurring invoice drafts and commercial credit allowances. It advances the original sales checklist; it does not certify 80% production readiness. The hard launch gates in [production readiness](15-production-readiness.md) still apply. Staff invitations remain deferred.

## Delivered behavior

- **POS checkout:** select an active customer, reviewed products, retail/wholesale pricing and a payment already received. Confirm the cart and receipt. The server records today's invoice, FEFO stock consumption/COGS and receipt together, or rolls back everything. Cash tender may exceed the total and records change; bank/mobile money must match exactly. No transfer or charge is initiated. A printable SoCane development receipt is available immediately.
- **Price lists:** each active product has its existing retail price and an optional staff-entered wholesale price. Wholesale starts unset. Invoices, quotations, POS and recurring drafts retain the chosen channel and exact prices. Posting/conversion rejects stale prices. No volume discounts or tax rates are inferred.
- **Recurring schedules:** staff save customer, lines, channel, monthly cadence, optional end date and payment terms. Generate the next due invoice draft manually, one occurrence at a time. Current prices are used. Posting, sending and collection remain separate. Month-end cadence preserves its anchor (31 January → February's last day → 31 March). Existing occurrences prevent changing cadence/start; pause or replace a schedule when needed. No background scheduler is installed.
- **Credit allowances:** administrators/accountants may reduce the unpaid portion of a posted invoice using a reviewed reason/date/reference. The journal debits sales revenue and credits receivables. Collection cannot exceed the net balance. Notes are immutable with linked reversals; dated reports include credits only from their date and restore their effect from reversal date. These are commercial amount allowances: partial stock returns, refunds, overpayment credits and statutory tax credit notes remain outside this release.

Sales workers can use POS and recurring drafts and read credit history. They cannot invoke unrestricted invoice posting, finance-only credit posting, internal accounting helpers or company finance snapshots. Company locks, exact decimal strings, open fiscal periods, version checks and payload-specific replay controls protect mutations. Production posting remains locked.

## Where to find it

Sign in to the business workspace. **POS checkout** is a main module. **Planning & finance tools** contains **Recurring invoice drafts** and **Credit allowances**. Product editors and invoice/quotation drafts offer the two price lists. Staff must supply actual customers, stock, recipes and wholesale values; no live business setup is fabricated.

## Recovery and compatibility

Exports include POS, credit and recurrence facts and private replay records, with exact monetary strings. The isolated recovery drill restores these sources and checks inventory/journal controls. This remains a logical development recovery, not a full hosted Auth/Storage restore. Backups require matching schema; use the repository revision matching an older export, then migrate the isolated restored database through a reviewed upgrade. Do not bypass schema checks.

## Verification

- 101 unit/database/CLI tests cover wholesale prices, atomic checkout/rollback, expiry, replay, cash change, overcollection, sales/finance/company isolation, immutable credits, dated AR/revenue reversals, month-end schedules, quotation conversion and restoration of new source records.
- 48 desktop/mobile browser checks cover the existing workflows plus POS receipt preview and recurring draft generation. The POS browser test initially used an exact nested-label locator that did not resolve; using the accessible combobox name fixed it. All eight sales checks passed on rerun.
- Hosted migration `20261228075706_sales_completion.sql` is applied. A transaction-only synthetic hosted check exercised cashier POS/replay/change, recurring draft generation, finance credit/receipt/reversal, export and journal balance. All fixtures and temporary memberships were rolled back; no accounts were created or invited.
- Supabase security, performance and health checks completed. The existing Free-plan leaked-password-protection warning remains; no paid upgrade was introduced.

## Next priorities

Complete manufacturing yield/performance views and the classified cash-flow report, then address staff data/acceptance, real opening review and hosted recovery/operations gates. The full original scope also includes payroll/statutory configuration, employee/staff tools, bulk import and richer inventory controls. Feature delivery alone cannot establish launch readiness; production remains blocked until those applicable launch gates are evidenced.
