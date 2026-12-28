# Staff data preparation

Use **Business workspace → Planning & finance tools → Data setup & import**. Administrators and accountants can prepare business master records; only administrators can import or export the staff directory. Directory records do not create sign-in accounts, grant roles, send invitations or calculate payroll.

These files contain **headers only**, with no invented SoCane records:

- [Products and prices](products.csv)
- [Customers](customers.csv)
- [Suppliers](suppliers.csv)
- [Stock items](items.csv)
- [Recipes](recipes.csv)
- [Staff directory](staff.csv)

For changes to existing records, use **Export current records for editing** inside the app. The export includes the correct IDs and versions. Do not use a blank template to recreate an existing SKU, staff code or matching contact.

## Preparation order

1. Review products, bottle sizes and retail/optional wholesale prices. Existing menu-reference products start inactive; review each value before activation.
2. Enter actual customers and suppliers, with business contact details.
3. Enter raw, packaging and finished stock items. Use the same product SKU in a finished item's product_sku column. A product has one finished-stock item in the current single-location model.
4. Enter recipes after their stock items exist and are active. Use one CSV record per ingredient and repeat the recipe fields. quantity_per_bottle is the actual reviewed recipe standard, not a supplied sample.
5. Administrators may enter the staff directory using your own staff codes and work contacts. position describes a job and is not an application role.
6. Review the setup counts, then enter opening quantities/costs and accountant-approved balances through their controlled workflows. Complete the receive → produce → sell/collect → reconcile acceptance cycle with the workers who will use it.

## CSV rules

Save as **CSV UTF-8 (comma-separated)**, up to 200 data records and 500 KB per file. Keep the header names; column order can change. Use true or false for active; uppercase TRUE/FALSE exported by spreadsheets is accepted. Use exact decimals with a dot and at most four decimal places, without GHS symbols, grouping commas or exponents. Format phone columns as text in your spreadsheet before editing so leading zeros survive. Dates use YYYY-MM-DD; do not let the spreadsheet rewrite them into an ambiguous local format.

For a new record, leave id blank and version blank or 0. For an update, retain the exported id and version. Blank optional fields clear those existing values, including wholesale_price, phone/address and staff start date. No import deletes a record; active=false deactivates it. Every row's full reviewed values replace the editable fields for that record.

Spreadsheet-safe exports prefix formula-like text (+, -, =, @) with an apostrophe. The importer removes that escape. Literal leading apostrophes are doubled on export. Treat formula-like names/notes as literal data; never evaluate them as spreadsheet formulas.

## Field notes

| Dataset | Required business fields | Optional fields / relationships |
|---|---|---|
| Products | sku (up to 40 characters), name, positive whole size_ml, positive price, active | wholesale_price is positive or blank; blank clears it |
| Customers / suppliers | name, active | email, phone, address; matching name/email requires an explicit exported ID/version |
| Stock items | sku, name, kind, unit, minimum, active | kind is raw/packaging/finished; unit is kg/litre/piece; finished items require product_sku; other kinds leave it blank. minimum is an alert threshold, not opening stock |
| Recipes | name, output_sku, input_sku, positive quantity_per_bottle, active | One record per distinct ingredient. Repeat id/version/name/output_sku/active consistently. Up to 40 inputs per recipe. Output must be active finished stock; ingredients must be active raw/packaging stock |
| Staff directory | staff_code (up to 40 characters), name, active | position (100 characters), work_email, work_phone (50 characters), starts_on. No salary, bank, government ID, tax, medical or authentication fields |

SKUs and staff codes are normalized to uppercase. Contact names are limited to 150 characters in the importer; email is at most 254 characters, phone 50 and address 500. Existing used stock item kind/unit/product links cannot be changed, and current version checks remain enforced.

## Preview and commit

Choose a dataset and CSV. Local validation checks its structure, then server validation checks the current company records and business rules. The preview transaction is rolled back; it saves no master records, versions, source requests, audit entries or import history. Fix errors in the file and select the corrected file.

Review creates/updates, every record's fields, cleared optional values, prices and active flags. Tick the review confirmation, then commit. The server repeats validation against current versions. The whole batch succeeds together or rolls back. Successful batches appear in import history with an import ID.

If a network error leaves the outcome unclear, retry the **same preview**; its stable request key confirms the existing result instead of importing again. If the page was reloaded, check history and export current records before selecting the file again. After successful updates, download a fresh export for the next edit because versions have advanced.

The original file is parsed in the browser. Normalized records are transmitted to the company's protected Supabase database for validation/commit; successful requests and business records are retained in the private audit/recovery data. No complete source CSV file is stored. Keep downloaded contact/staff files within the company’s normal access and retention rules.

Imports do not cover opening stock, journals, invoices, payments, tax rates, payroll, wages, passwords, memberships or sign-in invitations. A populated checklist is not accountant approval or a production-launch certificate.
