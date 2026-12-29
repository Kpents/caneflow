import { test, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import type { SalesState } from "../../src/features/sales/model";
const company = "00000000-0000-4000-8000-000000000001",
  user = "00000000-0000-4000-8000-000000000010";
async function mockWorkspace(
  page: import("@playwright/test").Page,
  role = "administrator",
) {
  const state: SalesState = {
    customers: [],
    credits: [],
    checkouts: [],
    schedules: [],
    occurrences: [],
    inventory_enabled: true,
    products: [
      {
        id: "00000000-0000-4000-8000-000000000102",
        sku: "SYN-250",
        name: "Synthetic juice",
        size_ml: 250,
        price: "20.0000",
        active: true,
        source: "Synthetic browser fixture",
        version: 1,
      },
    ],
    invoices: [],
    receipts: [],
    accounts: [],
    settings: null,
  };
  const payload = Buffer.from(
    JSON.stringify({ sub: user, exp: 4102444800, role: "authenticated" }),
  ).toString("base64url");
  await page.addInitScript(
    ({ user, payload }) => {
      localStorage.setItem(
        "sb-caneflow-test-auth-token",
        JSON.stringify({
          access_token: `eyJhbGciOiJIUzI1NiJ9.${payload}.synthetic`,
          refresh_token: "synthetic-refresh",
          expires_at: 4102444800,
          expires_in: 3600,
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
      );
    },
    { user, payload },
  );
  await page.route("https://caneflow-test.supabase.co/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/automation_snapshot"))
      return route.fulfill({
        json: { available: false, due_schedules: 0, settings: null },
      });
    if (path.includes("/memberships"))
      return route.fulfill({
        json: [
          {
            company_id: company,
            role,
            companies: {
              id: company,
              name: "Synthetic SoCane",
              environment: "development",
            },
          },
        ],
      });
    if (path.endsWith("/sales_extra_command")) {
      const c = route.request().postDataJSON().p_command;
      if (c.action === "checkout") {
        state.invoices.push({
          id: c.invoice_id,
          customer_id: c.customer_id,
          invoice_date: c.date,
          due_date: c.date,
          notes: "",
          customer_snapshot: state.customers[0],
          lines: [
            {
              product_id: state.products[0].id,
              sku: "SYN-250",
              name: "Synthetic juice",
              size_ml: 250,
              quantity: "2",
              price: "20.0000",
              total: "40.0000",
            },
          ],
          total: "40.0000",
          paid: "40.0000",
          credited: "0",
          state: "posted",
          number: "SYN-POS-1",
          journal_id: "synthetic-j",
          version: 2,
        });
        state.checkouts!.push({ ...c, change: "10.0000" });
      }
      if (c.action === "schedule_save")
        state.schedules!.push({
          ...c,
          next_date: c.starts_on,
          anchor_day: 28,
          version: 1,
        });
      if (c.action === "schedule_generate") {
        state.occurrences!.push({
          schedule_id: c.id,
          date: "2026-01-01",
          invoice_id: c.invoice_id,
        });
        const schedule = state.schedules!.find((s) => s.id === c.id)!;
        schedule.next_date = "2099-01-01";
        schedule.version++;
      }
      if (c.action === "credit") {
        state.credits!.push({
          ...c,
          journal_id: "synthetic-credit",
          reversal_id: null,
        });
        state.invoices[0].credited = c.amount;
      }
      return route.fulfill({
        json: c.action === "checkout" ? c.invoice_id : c.id,
      });
    }
    if (path.endsWith("/sales_snapshot")) return route.fulfill({ json: state });
    if (path.endsWith("/sales_command")) {
      const c = route.request().postDataJSON().p_command;
      if (c.action === "customer") state.customers.push({ ...c, version: 1 });
      if (c.action === "draft")
        state.invoices.push({
          id: c.id,
          customer_id: c.customer_id,
          invoice_date: c.date,
          due_date: c.due_date,
          notes: c.notes,
          customer_snapshot: state.customers[0],
          lines: [
            {
              product_id: state.products[0].id,
              sku: "SYN-250",
              name: "Synthetic juice",
              size_ml: 250,
              quantity: "2",
              price: "20.0000",
              total: "40.0000",
            },
          ],
          total: "40.0000",
          paid: "0",
          state: "draft",
          number: null,
          journal_id: null,
          version: 1,
        });
      return route.fulfill({ json: c.id });
    }
    return route.fulfill({ json: [] });
  });
  return state;
}
test("staff can add a customer, save a draft and review a printable exact total", async ({
  page,
  isMobile,
}) => {
  await mockWorkspace(page);
  await page.goto("/#/workspace?view=sales");
  await expect(
    page.getByRole("heading", { name: "Sales & invoicing" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Customers", exact: true }).click();
  await page.getByRole("button", { name: "Add customer", exact: true }).click();
  await page
    .getByLabel("Name", { exact: true })
    .fill("Synthetic browser customer");
  await page.getByLabel("Phone", { exact: true }).fill("0000000000");
  await page
    .getByRole("button", { name: "Save customer", exact: true })
    .click();
  await expect(
    page.getByText("Synthetic browser customer", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Invoices", exact: true }).click();
  await page.getByRole("button", { name: "New draft", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "New invoice draft", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Customer", exact: true })
    .selectOption({ label: "Synthetic browser customer" });
  await page
    .getByLabel("Product 1", { exact: true })
    .selectOption({ label: "Synthetic juice · 250 ml · GHS 20.0000" });
  await page.getByLabel("Quantity 1", { exact: true }).fill("2");
  await expect(page.getByText("GHS 40.0000", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await page.getByRole("button", { name: "View invoice", exact: true }).click();
  await expect(
    page.getByText("DRAFT — UNNUMBERED", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".sales-print")).toContainText("NOT A TAX INVOICE");
  await expect(page.locator(".sales-print")).toContainText("GHS 40.0000");
  await page.reload();
  await page.getByRole("button", { name: "View invoice", exact: true }).click();
  await expect(page.locator(".sales-print")).toContainText(
    "Synthetic browser customer",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await mkdir("docs/screenshots", { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: `docs/screenshots/${isMobile ? "mobile" : "desktop"}-sales.png`,
    fullPage: true,
  });
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".sales-print")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Reload sales" }),
  ).not.toBeVisible();
});
test("sales role cannot see finance actions and public menu has the seasonal price exception", async ({
  page,
}) => {
  await mockWorkspace(page, "sales");
  await page.goto("/#/workspace?view=sales");
  await expect(
    page.getByRole("heading", { name: "Sales & invoicing" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Account setup", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Products", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Edit product", exact: true }),
  ).toHaveCount(0);
  await page.goto("/#/sales");
  await expect(
    page.getByRole("heading", { name: "SoCane menu reference" }),
  ).toBeVisible();
  await expect(
    page.getByRole("row").filter({ hasText: "4.5 litres" }),
  ).toContainText("GHS 250");
});

test("cashier checkout records a reviewed cart and previews the receipt", async ({
  page,
}) => {
  const state = await mockWorkspace(page, "sales");
  state.customers.push({
    id: "synthetic-customer",
    name: "Synthetic buyer",
    email: "",
    phone: "",
    address: "",
    active: true,
    version: 1,
  });
  await page.goto("/#/workspace?view=pos");
  await expect(
    page.getByRole("heading", { name: "Point of sale", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Customer", exact: true })
    .selectOption("synthetic-customer");
  await page
    .getByLabel("Sales workflow product 1", { exact: true })
    .selectOption(state.products[0].id);
  await page.getByLabel("Sales workflow quantity 1", { exact: true }).fill("2");
  await page.getByLabel("Received amount GHS").fill("50");
  await page.getByLabel("Payment / sale reference").fill("SYN-CASH");
  await page.getByRole("checkbox").check();
  await page
    .getByRole("button", { name: "Record paid checkout", exact: true })
    .click();
  await expect(page.locator(".sales-print")).toContainText("SYN-POS-1");
  await expect(page.locator(".sales-print")).toContainText(
    "Cash change 10.0000",
  );
  await expect(page.locator(".sales-print")).toContainText(
    "NOT A TAX DOCUMENT",
  );
  expect(state.invoices).toHaveLength(1);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("recurring schedules generate a draft only and credit allowances are finance controlled", async ({
  page,
}) => {
  const state = await mockWorkspace(page);
  state.customers.push({
    id: "synthetic-customer",
    name: "Synthetic buyer",
    email: "",
    phone: "",
    address: "",
    active: true,
    version: 1,
  });
  await page.goto("/#/workspace?view=recurring");
  await page
    .getByRole("button", { name: "New recurring schedule", exact: true })
    .click();
  await page.getByLabel("Schedule name").fill("Synthetic monthly");
  await page
    .getByLabel("Recurring customer")
    .selectOption("synthetic-customer");
  await page.getByLabel("First occurrence").fill("2026-01-01");
  await page
    .getByLabel("Sales workflow product 1", { exact: true })
    .selectOption(state.products[0].id);
  await page
    .getByRole("button", { name: "Save recurring schedule", exact: true })
    .click();
  await page
    .getByRole("button", {
      name: "Generate next draft for Synthetic monthly",
      exact: true,
    })
    .click();
  await expect(
    page.getByText("1 drafts generated.", { exact: false }),
  ).toBeVisible();
  expect(state.invoices).toHaveLength(0);
  await page.goto("/#/workspace?view=credits");
  await expect(
    page.getByRole("button", { name: "Post credit allowance", exact: true }),
  ).toBeVisible();
});
