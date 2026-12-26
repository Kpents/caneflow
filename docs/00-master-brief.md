# CaneFlow — Master Development Prompt

## Project objective

Build CaneFlow, a comprehensive accounting, manufacturing and business management application for SoCane, a Ghanaian sugarcane juice manufacturer.

Use Built Africa (https://built.africa/global) as a functional reference. Research its publicly documented features and workflows. Develop an independent implementation without copying proprietary code or assets.

## Technology stack

- React, Vite and TypeScript
- Tailwind CSS and shadcn/ui
- Supabase PostgreSQL, Authentication and Storage
- Recharts for financial visualisations
- GitHub Pages for frontend hosting
- GitHub Actions for automated deployment
- Vitest and Playwright for testing
- Progressive Web App (PWA) architecture

Target zero initial infrastructure costs. Do not introduce paid dependencies without approval.

## Branding and UI

Application name: CaneFlow

Tagline: Business management by SoCane

Use the supplied SoCane logo and derive the colour palette from it.

- Primary: Forest green (#205531)
- Accent: Cane green (#A5D65D)
- Background: Off-white (#F7F9F5)
- Text: Charcoal (#19251D)
- Typography: Inter

Create a premium, minimalist financial dashboard with a collapsible sidebar, responsive layouts, consistent spacing, accessible typography and restrained animations.

Avoid excessive gradients, oversized cards, decorative elements and generic AI-generated dashboard aesthetics.

Support light and dark modes.

## Dashboard

Include:

- Total revenue
- Gross and net profit
- Total expenses
- Cash and bank balances
- Outstanding receivables and payables
- Revenue versus expenses chart
- Cash flow chart
- Sales by product and flavour
- Inventory alerts
- Recent transactions
- Production performance
- Date range filters
- Quick transaction actions

All financial metrics must eventually derive from actual recorded transactions.

## Application modules

### Accounting
- Double-entry bookkeeping
- Chart of accounts
- General ledger
- Journal entries
- Trial balance
- Bank reconciliation
- Cash and mobile money accounts
- Fiscal periods and opening balances

### Sales
- Invoices
- Quotations
- Receipts
- Credit notes
- Point of sale
- Customer management
- Recurring invoices
- Wholesale and retail pricing

### Purchases and expenses
- Supplier management
- Purchase orders
- Supplier bills
- Expense tracking
- Receipt attachments
- Payment tracking

### Inventory
- Raw materials
- Packaging materials
- Finished products
- Stock movements
- Stock adjustments
- Batch and expiry tracking
- Low-stock alerts
- Multiple storage locations

### Manufacturing
- Bills of materials and recipes
- Production orders
- Production batches
- Raw material consumption
- Production yield
- Wastage and spoilage
- Labour and overhead allocation
- Manufacturing cost per bottle
- Product profitability

### Financial reports
- Income statement
- Balance sheet
- Cash flow statement
- Accounts receivable ageing
- Accounts payable ageing
- Inventory valuation
- Product profitability
- Budget versus actual performance
- PDF and CSV exports

### Payroll and administration
- Employee records
- Payroll processing
- Payslips
- Configurable Ghanaian statutory deductions
- User roles and permissions
- Audit logs
- Company settings
- Data import and export

## Ghana-specific requirements

Use GHS as the default currency.

Support cash, bank transfers and mobile money payment methods.

Design configurable tax and payroll rules. Verify applicable Ghanaian tax, VAT, PAYE and SSNIT requirements before implementing statutory calculations. Do not invent tax rates.

## Accounting integrity

Financial accuracy takes priority over visual appearance.

- Every posted journal entry must balance.
- Use precise decimal arithmetic for monetary values.
- Prevent duplicate transaction posting.
- Posted transactions must be corrected through controlled reversals or adjustments.
- Maintain complete transaction histories and audit trails.
- Financial reports must reconcile with the general ledger.
- Inventory and manufacturing transactions must generate appropriate accounting entries.
- Enforce financial period locking.
- Perform critical transaction validation server-side.

## Security

- Require authentication for business data.
- Implement Supabase Row Level Security.
- Enforce permissions at the database level.
- Support administrator, accountant, sales, inventory and production roles.
- Never expose privileged API keys.
- Never commit credentials or actual financial records to GitHub.
- Provide database backup and restoration procedures.
- Use synthetic data for development and testing.

## Development workflow

Before implementing the complete application:

1. Research Built Africa's documented functionality.
2. Create a comprehensive feature parity matrix.
3. Produce a product requirements document.
4. Define the application architecture.
5. Design the database schema and relationships.
6. Define accounting rules and transaction flows.
7. Create a phased implementation roadmap.
8. Create AGENTS.md with persistent development instructions.
9. Establish automated testing requirements.

Save these documents in the repository under `/docs`.

## Implementation phases

Phase 1: Project foundation, branding, navigation, authentication and dashboard.

Phase 2: Accounting engine and chart of accounts.

Phase 3: Sales, purchases and expenses.

Phase 4: Inventory and manufacturing.

Phase 5: Financial reporting and reconciliation.

Phase 6: Payroll, administration and additional functionality.

Phase 7: Security testing, accounting validation and deployment.

## Deployment

Configure GitHub Pages deployment through GitHub Actions.

Ensure correct base paths, client-side routing, PWA configuration and environment variable handling.

Use Supabase for backend functionality. Do not rely on GitHub Pages to execute server-side code.

## Initial assignment

Complete the research, planning and architecture documentation first.

Then implement the Phase 1 application shell with the SoCane branding, responsive sidebar, dashboard and clearly labelled demonstration data.

Do not implement unverified accounting logic or claim incomplete modules are functional.

Stop after Phase 1 and present the implementation, test results, known limitations and recommended next steps for review.