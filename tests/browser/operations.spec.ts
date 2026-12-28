import { test, expect, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import type { OperationsState } from "../../src/features/operations/model";
const company = "22222222-0000-4000-8000-000000000001",
  user = "22222222-0000-4000-8000-000000000010";
async function mock(page: Page, role = "administrator") {
  const reviews: any[] = [];
  const state: OperationsState = {
    suppliers: [],
    items: [
      {
        id: "raw",
        sku: "SYN-CANE",
        name: "Synthetic cane",
        kind: "raw",
        unit: "kg",
        product_id: null,
        minimum: "2",
        on_hand: "20",
        active: true,
        version: 1,
      },
      {
        id: "pack",
        sku: "SYN-BOTTLE",
        name: "Synthetic bottle",
        kind: "packaging",
        unit: "piece",
        product_id: null,
        minimum: "10",
        on_hand: "100",
        active: true,
        version: 1,
      },
      {
        id: "finished",
        sku: "SYN-FIN",
        name: "Synthetic juice 250",
        kind: "finished",
        unit: "piece",
        product_id: "product",
        minimum: "0",
        on_hand: "0",
        active: true,
        version: 1,
      },
    ],
    lots: [],
    recipes: [
      {
        id: "recipe",
        name: "Synthetic recipe",
        output_item: "finished",
        inputs: [
          { item_id: "raw", quantity: "0.25" },
          { item_id: "pack", quantity: "1" },
        ],
        active: true,
        version: 1,
      },
    ],
    events: [],
    settings:
      role === "administrator"
        ? {
            raw: "raw-account",
            packaging: "pack-account",
            finished: "finished-account",
            payable: "ap",
            cogs: "cogs",
            waste: "waste",
            opening: "capital",
          }
        : null,
    accounts: [],
    products: [
      { id: "product", name: "Synthetic juice", sku: "SYN-250", size_ml: 250 },
    ],
  };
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
            email: "pilot-synthetic@example.invalid",
            aud: "authenticated",
            app_metadata: {},
            user_metadata: {},
            created_at: "2026-12-24T00:00:00Z",
          },
        }),
      ),
    { user, payload },
  );
  const commands: Record<string, any>[] = [];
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
              name: "Synthetic pilot",
              environment: "development",
            },
          },
        ],
      });
    if (path.endsWith("/operation_snapshot"))
      return route.fulfill({ json: state });
    if (path.endsWith("/operation_command")) {
      const c = route.request().postDataJSON().p_command;
      commands.push(c);
      if (c.action === "supplier") state.suppliers.push({ ...c, version: 1 });
      if (c.action === "purchase")
        state.events.push({
          id: c.id,
          kind: "purchase",
          reference: c.reference,
          date: c.date,
          due_date: c.due_date,
          supplier_id: c.supplier_id,
          document_id: null,
          amount: "10.0000",
          paid: "0",
          detail: { notes: c.notes },
          journal_id: "j",
          reversal_id: null,
        });
      if (c.action === "production")
        state.events.push({
          id: c.id,
          kind: "production",
          reference: c.reference,
          date: c.date,
          due_date: null,
          supplier_id: null,
          document_id: null,
          amount: role === "production" ? null : "4.0000",
          paid: role === "production" ? null : "0",
          detail: {
            notes: c.notes,
            recipe: state.recipes[0],
            actual_inputs: c.inputs,
            inbound: [
              {
                item_id: "finished",
                quantity: "4",
                ...(role === "production" ? {} : { cost: "4.0000" }),
              },
            ],
          },
          journal_id: "production-journal",
          reversal_id: null,
        });
      return route.fulfill({ json: c.id });
    }
    if (path.endsWith("/review_cash_flow")) {
      const c = route.request().postDataJSON().p_command;
      reviews.push({
        ...c,
        cash_accounts: ["cash", "bank", "mobile"],
        version: 1,
        reviewed_at: "2026-12-28T00:00:00Z",
        reviewed_by: user,
      });
      return route.fulfill({ json: c.journal_id });
    }
    if (path.endsWith("/business_snapshot"))
      return route.fulfill({
        json: {
          cashFlowReviews: reviews,
          ledger: {
            accounts: [
              {
                id: "cash",
                code: "1000",
                name: "Synthetic cash",
                type: "Asset",
                active: true,
              },
              {
                id: "capital",
                code: "3000",
                name: "Synthetic capital",
                type: "Equity",
                active: true,
              },
            ],
            journals: [
              {
                id: "j",
                key: "k",
                reference: "Synthetic opening",
                description: "Synthetic",
                date: "2026-12-24",
                postedAt: "2026-12-24T00:00:00Z",
                lines: [
                  { accountId: "cash", debit: "10", credit: "0" },
                  { accountId: "capital", debit: "0", credit: "10" },
                ],
              },
            ],
            periods: [],
            audit: [],
          },
          sales: {
            customers: [],
            products: [],
            invoices: [],
            receipts: [],
            settings: {
              cash: "cash",
              bank: "bank",
              mobile_money: "mobile",
              receivable: "ar",
              revenue: "revenue",
            },
            accounts: [],
          },
          operations: state,
        },
      });
    return route.fulfill({ json: [] });
  });
  return { state, commands };
}
test("finance staff enter a supplier and a received stock bill", async ({
  page,
  isMobile,
}) => {
  const { commands } = await mock(page);
  await page.goto("/#/workspace?view=purchases");
  await expect(
    page.getByRole("heading", { name: "Purchases & expenses", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add supplier", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Synthetic supplier");
  await page
    .getByRole("button", { name: "Save supplier", exact: true })
    .click();
  await expect(
    page.getByText("Synthetic supplier", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Record received bill", exact: true })
    .click();
  await page
    .getByLabel("Supplier", { exact: true })
    .selectOption({ label: "Synthetic supplier" });
  await page.getByLabel("Reference", { exact: true }).fill("SYN-BILL-1");
  await page.getByLabel("Received item 1", { exact: true }).selectOption("raw");
  await page.getByLabel("quantity 1", { exact: true }).fill("5");
  await page.getByLabel("unit_cost 1", { exact: true }).fill("2");
  await page.getByLabel("lot 1", { exact: true }).fill("SYN-LOT-1");
  await page
    .getByRole("button", { name: "Post purchase", exact: true })
    .click();
  await expect(page.getByText("SYN-BILL-1", { exact: true })).toBeVisible();
  expect(commands.at(-1)?.lines[0]).toMatchObject({
    quantity: "5",
    unit_cost: "2",
    lot: "SYN-LOT-1",
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await mkdir("docs/screenshots", { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: `docs/screenshots/${isMobile ? "mobile" : "desktop"}-purchases.png`,
    fullPage: true,
  });
});
test("production staff record recipe-based actual consumption without finance access", async ({
  page,
}) => {
  const { commands } = await mock(page, "production");
  await page.goto("/#/workspace");
  await expect(
    page.getByRole("heading", { name: "Manufacturing", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Purchases workspace", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Record production batch", exact: true })
    .click();
  await page
    .getByLabel("Production recipe", { exact: true })
    .selectOption("recipe");
  await page.getByLabel("Actual bottles produced", { exact: true }).fill("4");
  await expect(
    page.getByLabel("Actual Synthetic cane", { exact: true }),
  ).toHaveValue("1.0000");
  await page.getByLabel("Reference", { exact: true }).fill("SYN-PRODUCTION-1");
  await page.getByLabel("Output batch code", { exact: true }).fill("SYN-FIN-1");
  await page.getByLabel("Output expiry", { exact: true }).fill("2026-12-31");
  await page
    .getByRole("button", { name: "Post production", exact: true })
    .click();
  await expect(
    page.getByRole("row").filter({ hasText: "SYN-PRODUCTION-1" }),
  ).toBeVisible();
  expect(commands.at(-1)?.inputs).toEqual([
    { item_id: "raw", quantity: "1.0000" },
    { item_id: "pack", quantity: "4.0000" },
  ]);
  await expect(page.getByText("Restricted", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: "Manufacturing performance",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("row").filter({ hasText: "Synthetic cane · kg" }),
  ).toContainText("100.00%");
  const download = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Export manufacturing CSV", exact: true })
    .click();
  expect((await download).suggestedFilename()).toBe(
    "caneflow-manufacturing-performance.csv",
  );
});
test("live overview and report CSV derive from a connected snapshot", async ({
  page,
  isMobile,
}) => {
  await mock(page);
  await page.goto("/#/workspace");
  await expect(
    page.getByRole("heading", { name: "Business overview", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Connected pilot data", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("GHS 10.0000", { exact: true }).first(),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Reports workspace", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Financial reports", exact: true }),
  ).toBeVisible();
  const download = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Export report CSV", exact: true })
    .click();
  expect((await download).suggestedFilename()).toBe(
    "caneflow-financial-report.csv",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await mkdir("docs/screenshots", { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: `docs/screenshots/${isMobile ? "mobile" : "desktop"}-reports.png`,
    fullPage: true,
  });
});

test("finance reviews and reconciles a classified cash flow without changing journals", async ({
  page,
}) => {
  await mock(page);
  await page.goto("/#/workspace?view=reports");
  await page.getByLabel("Report from", { exact: true }).fill("2026-12-01");
  await expect(
    page.getByRole("heading", {
      name: "Classified cash-flow report",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("1 cash journals need review.", { exact: false }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Review Synthetic opening", exact: true })
    .click();
  await page.getByLabel("financing receipts GHS", { exact: true }).fill("10");
  await page
    .getByLabel("Classification reason")
    .fill("Synthetic reviewed capital contribution");
  await page
    .getByRole("button", { name: "Save cash-flow review", exact: true })
    .click();
  await expect(
    page.getByText(
      "All cash journals reviewed or identified as internal transfers.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    page
      .getByRole("cell")
      .filter({ hasText: "Synthetic reviewed capital contribution" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
