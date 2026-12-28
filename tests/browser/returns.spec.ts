import { test, expect, type Page } from "@playwright/test";
import { readFile, mkdir } from "node:fs/promises";
const company = "77777777-0000-4000-8000-000000000001",
  user = "77777777-0000-4000-8000-000000000010",
  product = "77777777-0000-4000-8000-000000000020",
  invoice = "77777777-0000-4000-8000-000000000030";
async function mock(page: Page, role = "administrator", existing = false) {
  const buyer = {
    id: "77777777-0000-4000-8000-000000000040",
    name: "Synthetic buyer",
    email: "",
    phone: "",
    address: "",
    active: true,
    version: 1,
  };
  const ret: any = {
    id: crypto.randomUUID(),
    invoice_id: invoice,
    date: "2026-12-24",
    reference: "SYN-RETURN",
    reason: "Synthetic inspected return",
    disposition: "restock",
    return_number: 1,
    amount: "20.0000",
    refund: "10.0000",
    cost: role === "sales" ? null : "1.0000",
    method: "bank",
    credit_id: crypto.randomUUID(),
    event_id: crypto.randomUUID(),
    refund_journal_id: crypto.randomUUID(),
    reversal_id: null,
    refund_reversal_id: null,
    lines: [
      {
        product_id: product,
        quantity: "1",
        price: "20.0000",
        amount: "20.0000",
        ...(role === "sales"
          ? {}
          : {
              allocations: [
                {
                  source_index: 1,
                  source_lot: crypto.randomUUID(),
                  item_id: crypto.randomUUID(),
                  quantity: "1",
                  cost: "1.0000",
                  return_lot: "SYN-RETURN-LOT",
                },
              ],
            }),
      },
    ],
  };
  const state: any = {
    return_sources:
      role === "sales"
        ? []
        : [
            {
              invoice_id: invoice,
              product_id: product,
              source_index: 1,
              lot_id: crypto.randomUUID(),
              code: "SYN-ORIGINAL-LOT",
              expiry: "2099-12-31",
              remaining: "3.0000",
            },
          ],
    customers: [buyer],
    products: [
      {
        id: product,
        sku: "SYN-250",
        name: "Synthetic juice",
        size_ml: 250,
        price: "20.0000",
        active: true,
        source: "Synthetic fixture",
        version: 1,
      },
    ],
    invoices: [
      {
        id: invoice,
        customer_id: buyer.id,
        invoice_date: "2026-12-24",
        due_date: "2026-12-31",
        notes: "Synthetic fixture",
        lines: [
          {
            product_id: product,
            sku: "SYN-250",
            name: "Synthetic juice",
            size_ml: 250,
            quantity: "3",
            price: "20.0000",
            total: "60.0000",
          },
        ],
        total: "60.0000",
        paid: existing ? "40.0000" : "50.0000",
        credited: existing ? "20.0000" : "0.0000",
        customer_snapshot: buyer,
        state: "posted",
        number: "DEV-SYN-001",
        journal_id: crypto.randomUUID(),
        version: 2,
      },
    ],
    receipts: [],
    credits: [],
    returns: existing ? [ret] : [],
    accounts: [],
    settings: null,
    inventory_enabled: true,
  };
  const commands: any[] = [];
  let fail = false;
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
              name: "Synthetic returns company",
              environment: "development",
            },
          },
        ],
      });
    if (path.endsWith("/sales_snapshot")) return route.fulfill({ json: state });
    if (path.endsWith("/return_command")) {
      const body = route.request().postDataJSON(),
        c = body.p_command;
      commands.push(body);
      if (fail) {
        fail = false;
        return route.fulfill({
          status: 400,
          json: {
            code: "P0001",
            message: "Invoice balance or refund changed; reload and review",
          },
        });
      }
      if (c.action === "return") {
        state.returns.push({
          ...ret,
          ...c,
          cost: "1.0000",
          amount: "20.0000",
          refund: "10.0000",
          lines: ret.lines,
        });
        state.invoices[0].paid = "40.0000";
        state.invoices[0].credited = "20.0000";
      } else {
        state.returns[0].reversal_id = crypto.randomUUID();
        state.invoices[0].paid = "50.0000";
        state.invoices[0].credited = "0.0000";
      }
      return route.fulfill({ json: c.id });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto("/#/workspace?view=returns");
  await expect(
    page.getByRole("heading", { name: "Sales returns & refunds", exact: true }),
  ).toBeVisible();
  return {
    state,
    commands,
    failNext: () => {
      fail = true;
    },
  };
}
test("finance reviews the exact credit/refund and records a linked correction", async ({
  page,
  isMobile,
}) => {
  const { commands } = await mock(page);
  await page
    .getByRole("combobox", { name: "Original posted invoice", exact: true })
    .selectOption(invoice);
  await page
    .getByRole("combobox", {
      name: "Original sold batch for SYN-250",
      exact: true,
    })
    .selectOption("1");
  await page
    .getByRole("textbox", { name: "Return quantity for SYN-250", exact: true })
    .fill("4");
  await expect(
    page.getByRole("button", { name: "Record reviewed return", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("textbox", { name: "Return quantity for SYN-250", exact: true })
    .fill("1");
  await page
    .getByRole("combobox", { name: "Inspection decision", exact: true })
    .selectOption("restock");
  await page.getByLabel("Return reference", { exact: true }).fill("SYN-RETURN");
  await page
    .getByLabel("Return and inspection reason", { exact: true })
    .fill("Synthetic inspected return with reviewed refund.");
  await page
    .getByRole("combobox", { name: "Actual refund method", exact: true })
    .selectOption("bank");
  await expect(
    page.getByText("refund already paid: GHS 10.0000", { exact: false }),
  ).toBeVisible();
  await page.getByRole("checkbox").check();
  await page
    .getByRole("button", { name: "Record reviewed return", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "SYN-RETURN · Recorded", exact: true }),
  ).toBeVisible();
  expect(commands[0].p_command).toMatchObject({
    expected_due: "10.0000",
    expected_refund: "10.0000",
    lines: [{ product_id: product, quantity: "1", source_index: 1 }],
    confirmed: true,
  });
  await page
    .getByRole("button", { name: "Correct SYN-RETURN", exact: true })
    .click();
  await page
    .getByLabel("Correction reason", { exact: true })
    .fill("Synthetic reviewed physical and refund correction.");
  await page.getByRole("checkbox").check();
  await page
    .getByRole("button", {
      name: "Record linked return correction",
      exact: true,
    })
    .click();
  await expect(
    page.getByRole("heading", { name: "SYN-RETURN · Corrected", exact: true }),
  ).toBeVisible();
  expect(commands[1].p_command.action).toBe("reverse_return");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page
    .getByRole("heading", { name: "Sales returns & refunds", exact: true })
    .click();
  await mkdir("docs/screenshots", { recursive: true });
  await page.screenshot({
    path: `docs/screenshots/sales-returns-${isMobile ? "mobile" : "desktop"}.png`,
    fullPage: true,
  });
});
test("sales sees return history and safe CSV without cost trace or financial posting controls", async ({
  page,
}) => {
  const { commands } = await mock(page, "sales", true);
  await expect(
    page.getByRole("heading", { name: "SYN-RETURN · Recorded", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", {
      name: "Original posted invoice",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Correct SYN-RETURN", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText(/recovered stock cost/)).toHaveCount(0);
  const waiting = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Export returns CSV", exact: true })
    .click();
  const download = await waiting;
  const csv = await readFile((await download.path())!, "utf8");
  expect(csv).toContain("SYN-RETURN");
  expect(csv).not.toContain("source_lot");
  expect(commands).toHaveLength(0);
});
test("a stale-balance rejection leaves the return unsaved and retains its exact retry identity", async ({
  page,
}) => {
  const { commands, state, failNext } = await mock(page);
  await page
    .getByRole("combobox", { name: "Original posted invoice", exact: true })
    .selectOption(invoice);
  await page
    .getByRole("combobox", {
      name: "Original sold batch for SYN-250",
      exact: true,
    })
    .selectOption("1");
  await page
    .getByRole("textbox", { name: "Return quantity for SYN-250", exact: true })
    .fill("1");
  await page
    .getByRole("combobox", { name: "Inspection decision", exact: true })
    .selectOption("discard");
  await page.getByLabel("Return reference", { exact: true }).fill("SYN-RETURN");
  await page
    .getByLabel("Return and inspection reason", { exact: true })
    .fill("Synthetic damaged goods and reviewed refund.");
  await page
    .getByRole("combobox", { name: "Actual refund method", exact: true })
    .selectOption("bank");
  await page.getByRole("checkbox").check();
  failNext();
  await page
    .getByRole("button", { name: "Record reviewed return", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "balance or refund changed",
  );
  expect(state.returns).toHaveLength(0);
  await page
    .getByRole("button", { name: "Record reviewed return", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "SYN-RETURN · Recorded", exact: true }),
  ).toBeVisible();
  expect(commands[0]).toEqual(commands[1]);
});
