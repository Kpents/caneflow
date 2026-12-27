# Sales workspace

This documents the first connected sales release. The [Monday staff pilot](14-monday-staff-pilot.md) adds optional operational setup, stock-linked sales/COGS and updated report boundaries; use that guide for the current pilot.

The signed-in workspace now includes **Sales workspace**, with customer maintenance, product and price review, versioned invoice drafts, controlled posting, receipts, reversals and a printable development invoice. `/sales` is a public reference page; it never exposes company customer or invoice records.

## Staff setup

1. Sign in, choose the development company and open **Sales workspace**.
   Each worker needs their own invited account and company membership assigned through trusted administrator setup. Self-sign-in never grants company access; this release does not add a staff-invitation screen.
2. An administrator reviews **Account setup** and chooses five distinct active ledger accounts: receivables, revenue, cash, bank and mobile money. Mappings freeze after the first posted invoice to preserve the receivable control account.
3. In **Products**, administrators/accountants review names, SKUs, sizes and prices, then activate the variants to be used. Inactive variants stay in history and cannot be invoiced.
4. Staff add authorized customer details in **Customers**. No customers or contact details have been invented or imported from website testimonials.
5. Create a draft with an active customer, dates, products and whole bottle quantities. Saving takes current server prices and calculates exact totals. Drafts can be edited or discarded. Concurrent edits require a refresh rather than silently overwriting each other.
6. Administrators/accountants post the saved draft into an open fiscal period, record already-received cash/bank/mobile money payments, and review outstanding balances. Recording a receipt does not collect or transfer money.
7. Use **Print / save PDF** on a reviewed invoice. Browser printing provides PDF export. All documents are prominently labelled development-only and are not tax invoices or requests for payment.

## Public menu import

The user supplied the [SoCane website menu](https://socanejuicegh.lovable.app/#menu) and its pricing screenshot. The website was read directly in the browser; its facts agreed with the supplied image.

Fourteen juices were identified: Plain Kane, Citron, Limone, Gingero, Lemint, Hello Passion, Linger Magic, Zingy Cane, Beetcane, Leminger, Citrus Rise, Mango Muse, Pine Burst and Melon Wave. Each is represented in six sizes, for **84 variants**. All imported variants start **inactive**, awaiting staff review. The source URL is retained; future website changes do not silently rewrite company prices.

| Size | General price (GHS) | Hello Passion (GHS) |
|---|---:|---:|
| 250 ml | 20 | 25 |
| 350 ml | 25 | 30 |
| 500 ml | 35 | 40 |
| 1 litre | 60 | 70 |
| 2 litres | 120 | 140 |
| 4.5 litres | 240 | 250 |

Hello Passion is explicitly described as seasonally priced. Gift boxes and event services are advertised without fixed prices; no rates or products were invented for these. Wholesale discounts, customer terms and credit limits remain for the business to specify.

## Financial and access rules

The database, not the browser, calculates line totals from current product prices. All amounts cross the API as decimal strings. Quantities are whole units from 1–999999, with up to 50 invoice lines. Overflow is rejected. Invoice and customer snapshots preserve historical facts even when master records change.

Posting debits the configured receivable account and credits revenue. Receipts debit the selected cash/bank/mobile money account and credit receivables. Company-row locking serializes invoice numbers, period changes, receipts and reversals; exact request replay handles lost responses. Overpayment, backdating before the source document, locked periods and another company's records are rejected. Invoice numbers use `DEV-INV-` and are assigned only on posting.

Posted facts and journal entries are immutable. Receipts must be reversed before cancelling a paid invoice; cancellation creates an inverse journal. Linked invoice/receipt journals cannot be reversed directly through the generic accounting command. The sales workflow keeps the subledger and general ledger together. Original records and audit events remain intact.

Sales staff can maintain customers and drafts and read their company's sales records. Administrators/accountants maintain products and post/receive/reverse. Only administrators configure account mappings. Inventory and production roles have no sales access. No client role may write the tables directly or grant itself membership. Authorization uses current membership records, never editable JWT metadata.

The migration is `20261227032100_sales_workspace.sql`. It adds company-scoped customers, products, sales settings, invoices and receipts, with RLS, explicit grants and private command implementation. Invoice lines are validated, normalized JSON snapshots rather than independently writable line records. Private replay records are not exposed through the Data API. Snapshot limits fail explicitly above 1000 customers/products/invoices or 5000 receipts; paginated reporting must be introduced before expanding these bounds.

## Limits and validation

Posting remains **development-only**, enforced server-side. Tax treatment is unconfigured; no zero-rating, exemption, VAT inclusion or statutory tax rate is inferred from menu prices. No stock movements, cost of goods sold, discounts, credit notes, automated collection, email delivery or production fiscal policy are implemented. Public overview figures remain independent synthetic illustrations.

57 local unit/database tests and 20 desktop/mobile browser checks passed. Database tests execute all migrations and exercise exact totals, stale versions, idempotency, role restrictions, direct-write denial, cross-company reads, whole quantities, price review, fiscal locks, production blocking, partial receipts, overpayment, linked reversals, history preservation and frozen mappings. Browser tests use intercepted synthetic sessions and API fixtures; they do not reuse disabled hosted QA accounts or claim to replace hosted Auth validation.

Hosted SQL smoke checks exercised the actual migration under the authenticated database role in an isolated transaction: exact totals, replay, partial receipt, overpayment rejection, linked-reversal protection, cancellation to zero, sales-role access and ledger isolation. All synthetic fixtures were rolled back. The import added products only; customers, owner-company invoices and receipts remained empty.

The existing Supabase leaked-password-protection warning remains as documented in [connected accounting](12-connected-accounting.md). No paid service was enabled. Static PWA updates offer an explicit reload prompt so staff can save open forms before applying a new release; authenticated responses are still never cached for offline use.

The production build and offline public-shell test also passed with the GitHub Pages `/caneflow/` base path.

Migration filenames have been aligned to the versions actually recorded in hosted `supabase_migrations.schema_migrations`. Applying through the management tool assigned its own timestamps; the reconciliation only renames local files and does not rerun DDL or rewrite hosted history. Future CLI workflows should first compare local and remote migration lists.
