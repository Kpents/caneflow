import { test, expect, type Page } from "@playwright/test";

const company = "33333333-0000-4000-8000-000000000001",
  user = "33333333-0000-4000-8000-000000000010";
async function mock(page: Page, role = "administrator") {
  const launch: any = {
    profile: null,
    reconciliations: [],
    lines: [
      {
        id: "33333333-0000-4000-8000-000000000020",
        account_id: "bank",
        date: "2026-12-24",
        reference: "SYN-DEPOSIT",
        description: "Synthetic deposit",
        amount: "100.0000",
      },
    ],
  };
  const operation: any = {
    suppliers: [],
    items: [],
    lots: [],
    recipes: [],
    events: [
      {
        id: "expense",
        kind: "expense",
        reference: "SYN-EXP",
        date: "2026-12-24",
        due_date: "2026-12-31",
        supplier_id: null,
        document_id: null,
        amount: "100.0000",
        paid: "0",
        detail: {},
        journal_id: "j",
        reversal_id: null,
      },
    ],
    settings: null,
    accounts: [],
    products: [],
  };
  const business = {
    ledger: {
      accounts: [
        {
          id: "bank",
          code: "1010",
          name: "Synthetic bank",
          type: "Asset",
          active: true,
        },
      ],
      journals: [],
      periods: [],
      audit: [],
    },
    sales: {
      customers: [],
      products: [],
      invoices: [],
      receipts: [],
      settings: null,
      accounts: [],
    },
    operations: operation,
  };
  operation.suppliers.push({
    id: "supplier",
    name: "Synthetic supplier",
    active: true,
    version: 1,
  });
  operation.items.push(
    {
      id: "raw",
      name: "Synthetic cane",
      kind: "raw",
      unit: "kg",
      minimum: "0",
      on_hand: "20",
      active: true,
      version: 1,
    },
    {
      id: "pack",
      name: "Synthetic bottle",
      kind: "packaging",
      unit: "piece",
      minimum: "0",
      on_hand: "20",
      active: true,
      version: 1,
    },
  );
  operation.recipes.push({
    id: "recipe",
    name: "Synthetic recipe",
    output_item: "finished",
    inputs: [
      { item_id: "raw", quantity: "0.25" },
      { item_id: "pack", quantity: "1" },
    ],
    active: true,
    version: 1,
  });
  operation.accounts.push({
    id: "expense-account",
    code: "6100",
    name: "Synthetic utilities",
    kind: "Expense",
  });
  (business.sales.customers as any[]).push({
    id: "customer",
    name: "Synthetic customer",
    active: true,
    version: 1,
  });
  (business.sales.products as any[]).push({
    id: "product",
    name: "Synthetic juice",
    sku: "SYN-250",
    size_ml: 250,
    price: "20",
    active: true,
    version: 1,
  });
  (business.ledger.accounts as any[]).push({
    id: "expense-account",
    code: "6100",
    name: "Synthetic utilities",
    type: "Expense",
    active: true,
  });
  (business.ledger.journals as any[]).push({
    id: "budget-journal",
    key: "synthetic-key",
    date: "2026-12-24",
    postedAt: "",
    reference: "SYN-UTILITIES",
    description: "Synthetic actual expense",
    lines: [
      { accountId: "expense-account", debit: "5", credit: "0" },
      { accountId: "bank", debit: "0", credit: "5" },
    ],
  });
  const docs: any[] = [];
  const attachments: any[] = [];
  const objects = new Map<string, Buffer>();
  const commands: any[] = [];
  const payload = Buffer.from(
    JSON.stringify({ sub: user, exp: 4102444800, role: "authenticated" }),
  ).toString("base64url");
  await page.addInitScript(
    ({ user, payload }) =>
      localStorage.setItem(
        "sb-caneflow-test-auth-token",
        JSON.stringify({
          access_token: `eyJhbGciOiJIUzI1NiJ9.${payload}.synthetic`,
          refresh_token: "synthetic-refresh",
          expires_at: 4102444800,
          token_type: "bearer",
          user: {
            id: user,
            email: "synthetic@example.invalid",
            aud: "authenticated",
            app_metadata: {},
            user_metadata: {},
            created_at: "2026-12-24T00:00:00Z",
          },
        }),
      ),
    { user, payload },
  );
  await page.route("https://caneflow-test.supabase.co/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.includes("/memberships"))
      return route.fulfill({
        json: [
          {
            company_id: company,
            role,
            companies: {
              id: company,
              name: "Synthetic company",
              environment: "development",
            },
          },
        ],
      });
    if (path.endsWith("/sales_snapshot"))
      return route.fulfill({ json: business.sales });
    if (path.endsWith("/planning_snapshot"))
      return route.fulfill({ json: docs });
    if (path.endsWith("/planning_command")) {
      const c = route.request().postDataJSON().p_command;
      commands.push(c);
      if (c.action === "save") {
        const i = docs.findIndex((d) => d.id === c.id);
        const d = {
          ...c,
          state: "draft",
          total: c.kind === "production_order" ? null : "40.0000",
          quantity: c.kind === "production_order" ? c.quantity : null,
          recipe_snapshot:
            c.kind === "production_order" ? operation.recipes[0] : null,
          party_snapshot: { name: "Synthetic party" },
          version: (c.version || 0) + 1,
          lines: c.lines.map((l: any) => ({
            ...l,
            name:
              c.kind === "budget" ? "Synthetic utilities" : "Synthetic juice",
            kind: "Expense",
            amount: l.amount || "40.0000",
          })),
        };
        if (i < 0) docs.push(d);
        else docs[i] = d;
      } else {
        const d = docs.find((d) => d.id === c.id);
        d.state =
          c.action === "issue"
            ? "issued"
            : c.action === "convert"
              ? "converted"
              : "cancelled";
        d.converted_id = c.result_id;
        d.version++;
      }
      return route.fulfill({ json: c.result_id ?? c.id });
    }
    if (path.endsWith("/launch_snapshot"))
      return route.fulfill({ json: launch });
    if (path.endsWith("/business_snapshot"))
      return route.fulfill({ json: business });
    if (path.endsWith("/operation_snapshot"))
      return role === "sales"
        ? route.fulfill({ status: 403, json: { message: "Not authorized" } })
        : route.fulfill({ json: operation });
    if (path.endsWith("/launch_command")) {
      const c = route.request().postDataJSON().p_command;
      commands.push(c);
      if (c.action === "profile")
        launch.profile = { ...c, version: c.version + 1 };
      if (c.action === "reconciliation_save") {
        const i = launch.reconciliations.findIndex((r: any) => r.id === c.id);
        const r = {
          ...c,
          state: "draft",
          version: (c.version || 0) + 1,
          book_closing: null,
          book_changed: false,
        };
        if (i < 0) launch.reconciliations.push(r);
        else launch.reconciliations[i] = r;
      }
      if (c.action === "reconciliation_finalize") {
        const r = launch.reconciliations.find((r: any) => r.id === c.id);
        r.state = "finalized";
        r.book_closing = "100.0000";
        r.version++;
      }
      return route.fulfill({ json: c.id ?? company });
    }
    if (path.endsWith("/attachment_snapshot"))
      return route.fulfill({ json: attachments });
    if (path.endsWith("/attachment_command")) {
      const a = route.request().postDataJSON();
      let record = attachments.find((x) => x.id === a.p_id);
      if (!record) {
        record = {
          id: a.p_id,
          event_id: a.p_event,
          name: a.p_name,
          mime: a.p_mime,
          bytes: a.p_bytes,
          path: `${company}/${a.p_event}/${a.p_id}.pdf`,
          state: "pending",
        };
        attachments.push(record);
      }
      if (a.p_finish) record.state = "attached";
      return route.fulfill({ json: a.p_id });
    }
    if (path.includes("/storage/v1/object/")) {
      const key = path.split("caneflow-receipts/")[1];
      if (route.request().method() === "POST") {
        objects.set(key, route.request().postDataBuffer()!);
        return route.fulfill({ json: { Key: "caneflow-receipts/" + key } });
      }
      const blob = objects.get(key);
      if (!blob)
        return route.fulfill({
          status: 404,
          json: { message: "Object not found" },
        });
      return route.fulfill({
        contentType: "application/pdf",
        body: Buffer.from("%PDF"),
      });
    }
    if (path.endsWith("/company_export"))
      return route.fulfill({
        json: {
          format: "caneflow-company-v1",
          company_id: company,
          exported_at: "2026-12-27",
          tables: {
            receipt_attachments: [],
            companies: [{ id: company, name: "Synthetic company" }],
          },
        },
      });
    return route.fulfill({ json: [] });
  });
  return { launch, commands };
}
test("sales staff issue a quotation and convert it to an invoice draft", async ({
  page,
}) => {
  const { commands } = await mock(page, "sales");
  await page.goto("/#/workspace?view=quotation");
  await page
    .getByRole("button", { name: "New quotation", exact: true })
    .click();
  await page.getByLabel("Document reference").fill("SYN-QUOTE");
  await page
    .getByRole("combobox", { name: "Customer", exact: true })
    .selectOption("customer");
  await page
    .getByRole("combobox", { name: "Planning item 1" })
    .selectOption("product");
  await page.getByLabel("Quantity 1", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Save planning draft" }).click();
  await page
    .getByRole("button", { name: "Issue SYN-QUOTE", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Convert SYN-QUOTE", exact: true })
    .click();
  await page.getByRole("button", { name: "Confirm conversion" }).click();
  await expect(
    page.getByRole("heading", { name: "SYN-QUOTE · converted" }),
  ).toBeVisible();
  expect(commands.at(-1)).toMatchObject({
    action: "convert",
    kind: "quotation",
    version: 2,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("production staff complete a planned order with actual recipe consumption", async ({
  page,
}) => {
  const { commands } = await mock(page, "production");
  await page.goto("/#/workspace?view=production_order");
  await page
    .getByRole("button", { name: "New production order", exact: true })
    .click();
  await page.getByLabel("Document reference").fill("SYN-PRODUCTION-ORDER");
  await page
    .getByRole("combobox", { name: "Production recipe" })
    .selectOption("recipe");
  await page.getByLabel("Planned bottles").fill("4");
  await page.getByRole("button", { name: "Save planning draft" }).click();
  await page
    .getByRole("button", { name: "Issue SYN-PRODUCTION-ORDER", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Convert SYN-PRODUCTION-ORDER", exact: true })
    .click();
  await page.getByLabel("Transaction reference").fill("SYN-BATCH-PLAN");
  await page.getByLabel("Output batch code").fill("SYN-BATCH-LOT");
  await page.getByLabel("Output expiry").fill("2026-12-31");
  await page.getByRole("button", { name: "Confirm conversion" }).click();
  await expect(
    page.getByRole("heading", { name: "SYN-PRODUCTION-ORDER · converted" }),
  ).toBeVisible();
  expect(commands.at(-1)?.inputs).toEqual([
    { item_id: "raw", quantity: "1.0000" },
    { item_id: "pack", quantity: "4.0000" },
  ]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("finance compares a reviewed budget with dated posted expenses", async ({
  page,
}) => {
  await mock(page);
  await page.goto("/#/workspace?view=budget");
  await page.getByRole("button", { name: "New budget", exact: true }).click();
  await page.getByLabel("Document reference").fill("SYN-DEC-BUDGET");
  await page.getByLabel("Budget start", { exact: true }).fill("2026-12-01");
  await page.getByLabel("Budget end", { exact: true }).fill("2026-12-31");
  await page
    .getByRole("combobox", { name: "Planning item 1" })
    .selectOption("expense-account");
  await page.getByLabel("Budget GHS 1", { exact: true }).fill("10");
  await page.getByRole("button", { name: "Save planning draft" }).click();
  await page
    .getByRole("button", { name: "Issue SYN-DEC-BUDGET", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "SYN-DEC-BUDGET · issued" }),
  ).toBeVisible();
  await expect(
    page.getByRole("cell", { name: "GHS 5.0000", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("cell", { name: "GHS -5.0000", exact: true }),
  ).toBeVisible();
});
