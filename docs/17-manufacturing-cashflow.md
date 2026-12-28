# Manufacturing performance and cash flow — 28 December 2026

This tranche adds connected manufacturing comparisons and a reviewed classified cash-flow management report. It does not certify 80% production readiness, statutory compliance or measured extraction yield. Production posting locks, deferred staff invitations and the zero-paid-service requirement remain in force.

## Manufacturing performance

The Manufacturing workspace and Financial reports show recorded batches by date, output bottles, the historical recipe revision, expected and actual consumption per ingredient/unit, quantity variance and recipe efficiency. Recipe efficiency means expected input divided by actual input times 100, calculated with exact fixed-point integers and rounded for display. Zero actual consumption is not measurable. A positive quantity variance means more input was used; kg, litres and pieces are never summed together.

This compares the recipe to recorded production, not sugarcane extraction yield, machine efficiency, labour productivity or independently measured waste. Physical yield measurements and production time are not collected yet. Missing historical snapshots remain unavailable rather than using today's recipe. Source item units are protected against changes after use; displayed item names are current labels.

Batches reversed on or before the report end are excluded; an earlier report retains the original batch until its reversal date. Finance sees recorded material/packaging cost plus reviewed expense allocations through the report end and per-bottle cost. This is not full product net profit. Production workers receive the historical recipe/actual quantities/reversal date without cost, consumed-lot costs, supplier records, account mappings or financial reports. Manufacturing CSV follows the same role restrictions and preserves exact amounts.

Use **Manufacturing → Manufacturing performance** for the standalone date controls and CSV. Finance can also use the Financial reports date range.

## Classified cash-flow report

Financial reports now separates operating, investing and financing receipts/payments, their net movements, unclassified net cash, opening/closing cash and a reconciliation difference. The activity categories follow the structure described by [IAS 7](https://www.ifrs.org/issued-standards/list-of-standards/ias-7-statement-of-cash-flows.html). This implementation is a development management report; applicable accounting policies and statutory disclosures still require accountant approval.

The scope is exactly the configured cash, bank and mobile money accounts. Confirm those mappings and any other cash-equivalent accounts before relying on totals. Foreign-currency/FX effects, noncash disclosures and statutory financing-liability reconciliations are not inferred. Interest, dividends and taxes need a reviewed applicable-period policy; no policy is guessed from account names.

Administrators/accountants choose **Review** beside an original journal and enter up to three activity splits with nonnegative exact receipt/payment strings and a reason. Each category appears once. Net classified cash must equal the journal's mapped cash movement; classified gross receipts/payments cannot exceed gross cash debits/credits. Any excluded equal amounts must represent internal transfers. Mixed external flows must be reviewed gross. Pure journals containing only mapped cash lines with zero net are identified as transfers and excluded. A zero-net journal with noncash lines remains pending until reviewed; zero net never by itself makes a report complete.

Reviews are versioned, company-scoped and audited with before/after facts. They change reporting metadata, never posted journal amounts. Exact retry does not duplicate review; a changed payload with the same key is rejected. Reversal journals inherit the original review with receipts/payments swapped on their actual date. Reviewing the original may restate prior-period classifications; the report explicitly describes this latest-policy behavior. Finalized statutory statement versions are not implemented.

Unknown entries remain visibly unclassified, including zero-net entries. Changed cash mappings invalidate previous reviews, including reviews for journals whose former cash account leaves scope; restore the reviewed scope or resolve the classification with your accountant. A balanced reconciliation difference alone does not mean all entries are classified. Financial CSV includes the categories, pending-review count and source review reasons; print uses the existing report layout.

## Data, recovery and verification

Migration `20261228082104_performance_cashflow.sql` is applied to caneflow-dev and aligned with hosted history. New finance-only review/request tables use RLS and revoked direct client grants. Public RPCs are invokers; checked private functions enforce current membership and company locks. A report review is metadata and does not reopen a locked posting period.

Company exports and the isolated recovery allowlist include reviews, exact JSON decimal strings and replay records. Matching schema remains required. No Auth credential or membership restoration or hosted disaster-recovery guarantee is claimed.

- 106 unit/database/CLI tests pass, including mixed/gross/zero-net classification, exact retry, stale versions/mappings, dated reversals, role/company isolation, restoration, historical recipes, missing/zero input handling and dated absorbed cost.
- Existing desktop/mobile browser checks passed; all eight operations checks passed after correcting an exact nested-text test locator. The full 50-check suite runs again in CI. Manufacturing CSV, production cost restrictions, finance review and responsive width are exercised.
- Recovery checks exceeded default time limits only when run concurrently with the full browser suite on the local machine. Running the suites separately passed without raising timeouts.
- Hosted transaction-only checks passed review/replay/stale denial, exact snapshot/export, reversal and production snapshot isolation. All synthetic records and temporary memberships were rolled back; no invitations/accounts or real business records were added.
- Build succeeds. Security, performance and health advisors retain only the existing Free-plan leaked-password-protection warning; no paid upgrade is authorized.

## Remaining launch work

Staff-maintained real setup and acceptance, accountant-approved opening balances/legal/tax treatment, full hosted Auth/database/Storage restore evidence, backup/retention/incident ownership and multi-user/device acceptance remain gates. The larger original scope still includes payroll/employee administration, verified statutory deductions, bulk import, staff management, richer stock/location controls, physical yield/time measurement and full net profitability. See [production readiness](15-production-readiness.md) and [sales completion](16-sales-completion.md).
