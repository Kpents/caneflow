# Built Africa research and feature parity

Reviewed 24 December 2026. Public marketing and help documentation only; no private account access, code or assets. “Documented” means advertised, not independently tested. Details not in these sources remain unverified. CaneFlow is an independent implementation.

Sources:
- [B1: Global overview](https://built.africa/global): connected finances and operations, onboarding through company setup and import.
- [B2: Accounting](https://www.built.africa/global/products/accounting): configurable accounts, journals and financial statements.
- [B3: Payroll](https://www.built.africa/global/products/payroll): payroll deductions, payslips and accounting integration.
- [B4: Ghana payroll](https://built.africa/gh/products/Payroll): employee salary setup, bank/mobile money payments and payslip sharing.
- [B5: Global plans](https://www.built.africa/global/pricing): quotes, inventory, POS, attachments, bank reconciliation and multicurrency. Plan availability varies; no price assumptions imported into CaneFlow.

| Capability | Public evidence | CaneFlow scope / phase | Phase 1 status |
|---|---|---|---|
| Overview and financial indicators | B1, B2 | GHS financial and production overview / 1 | Synthetic dashboard |
| Company setup and imports | B1 | Company settings, validated imports / 6 | Planned |
| Custom chart of accounts | B2 | Typed, versioned accounts / 2 | Planned |
| Journals and general ledger | B2 | Balanced immutable posting / 2 | Planned |
| Trial balance and periods | Exact workflow unverified | Locks and opening balances / 2 | Planned |
| Bank reconciliation | B2, B5 | Statement matching / 5 | Planned |
| Cash and mobile money | B4 documents payroll payment channels | Separate settlement accounts / 2–3 | Display fixtures only |
| Invoices and quotes | B1, B5 | Quote to invoice to receipt / 3 | Planned |
| Credit notes and recurring invoices | Not established by reviewed sources | Controlled credits and scheduler / 3 | Planned |
| POS, stock and account integration | B1, B5 | Retail and wholesale sales / 3–4 | Planned |
| Customers and CRM | B1 | Customer records / 3; SMS out of scope | Planned |
| Expenses and attachments | B1, B5 | Bills, receipts, suppliers and expenses / 3 | Planned |
| Purchase orders and supplier approval | Detailed workflow unverified | Procurement / 3 | Planned |
| Inventory | B1, B5 | Materials, packaging and finished goods / 4 | Alert fixtures only |
| Multiple locations | B1 MultiStore | Company stock locations / 4 | Planned |
| Batch, expiry and adjustments | Not established | Food traceability and stock ledger / 4 | Planned |
| Recipes, production, yield, waste | Not established | SoCane-specific manufacturing / 4 | Performance fixtures only |
| Labour, overhead and cost per bottle | Not established | Cost allocation / 4 | Planned |
| Income statement, balance sheet, cash flow | B2 | Ledger-reconciled statements / 5 | Chart fixtures only |
| Ageing, valuation, profitability | Exact reports unverified | Derived reports / 5 | Planned |
| Budgets and forecast | B1 | Budget vs actual / 5 | Planned |
| Payroll, deductions, payslips | B3, B4 | Effective-dated Ghana rules / 6 | Planned; no rates coded |
| Users and permissions | B5 multiple users; granularity unverified | Five database-enforced roles / 1–7 | Auth adapter; authorization planned |
| Audit, backup and restore | B2 general security claims | Immutable audit and tested recovery / 2–7 | Procedures designed |
| CSV and PDF | Exact export workflows unverified | CSV and PDF / 5–6 | Demo transaction CSV only |
| Digital payments and financing | B1 | Payment recording only; gateway/credit excluded | Not implemented |

Publicly described workflow: create company → import records → record sales/expenses/payroll → inspect updated reports. CaneFlow must validate posting, permissions and reconciliation independently. Marketing claims of compliance or security are not evidence for CaneFlow compliance.
