import { test, expect, type Page } from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";
import { csvFile, headers } from "../../src/features/setup/import";
const company = "88888888-0000-4000-8000-000000000001",
  user = "88888888-0000-4000-8000-000000000010";
async function mock(page: Page, role = "administrator") {
  const state: any = {
      sales: {
        products: [],
        customers: [],
        invoices: [],
        receipts: [],
        settings: null,
        accounts: [],
      },
      operations: {
        suppliers: [],
        items: [],
        lots: [],
        recipes: [],
        events: [],
        settings: null,
        accounts: [],
        products: [],
      },
      staff: [],
      imports: [],
      checks: {
        company_profile: false,
        open_periods: 2,
        opening_events: 0,
        individual_access: 1,
      },
    },
    commands: any[] = [];
  let snapshots = 0;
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
              name: "Synthetic setup company",
              environment: "development",
            },
          },
        ],
      });
    if (path.endsWith("/setup_snapshot")) {
      snapshots++;
      return route.fulfill({
        json: {
          ...state,
          staff: role === "administrator" ? state.staff : [],
          imports: state.imports.filter(
            (i: any) => role === "administrator" || i.dataset !== "staff",
          ),
        },
      });
    }
    if (path.endsWith("/setup_import")) {
      const body = route.request().postDataJSON(),
        c = body.p_command;
      commands.push(body);
      if (body.p_preview)
        return route.fulfill({
          json:
            c.dataset === "items"
              ? {
                  valid: false,
                  records: 1,
                  issues: [
                    {
                      record: 1,
                      message:
                        "Product SKU not found in this company; import products first",
                    },
                  ],
                }
              : { valid: true, issues: [], records: c.rows.length },
        });
      if (c.dataset === "staff")
        state.staff.push(...c.rows.map((r: any) => ({ ...r, version: 1 })));
      state.imports.unshift({
        id: c.id,
        dataset: c.dataset,
        filename: c.filename,
        record_count: c.rows.length,
        created_at: "2026-12-28T00:00:00Z",
      });
      return route.fulfill({
        json: { id: c.id, records: c.rows.length, replayed: false },
      });
    }
    return route.fulfill({ json: [] });
  });
  return { state, commands, snapshots: () => snapshots };
}
test("administrator validates, reviews and imports staff contacts without creating app access", async ({
  page,
  isMobile,
}) => {
  const { state, commands } = await mock(page);
  await page.goto("/#/workspace?view=data_setup");
  await expect(
    page.getByRole("heading", { name: "Data setup & import", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Dataset", exact: true })
    .selectOption("staff");
  const download = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Download blank template", exact: true })
    .click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("caneflow-staff-template.csv");
  expect(
    (await readFile((await file.path())!, "utf8")).trim().split("\n"),
  ).toHaveLength(1);
  const csv = csvFile([
    [...headers.staff],
    [
      "",
      "0",
      "SYN-WORKER",
      "Synthetic worker",
      "Synthetic operator",
      "worker@example.invalid",
      "00233001",
      "2026-12-01",
      "true",
    ],
  ]);
  await page.getByLabel("CSV file", { exact: true }).setInputFiles({
    name: "synthetic-staff.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await expect(
    page.getByText("Server validation passed. No changes were saved.", {
      exact: false,
    }),
  ).toBeVisible();
  expect(state.staff).toHaveLength(0);
  await expect(
    page.getByRole("button", { name: "Commit reviewed import", exact: true }),
  ).toBeDisabled();
  await page.getByRole("checkbox").check();
  await page
    .getByRole("button", { name: "Commit reviewed import", exact: true })
    .click();
  await expect(
    page.getByRole("row").filter({ hasText: "SYN-WORKER · Synthetic worker" }),
  ).toBeVisible();
  expect(state.staff).toHaveLength(1);
  expect(state.checks.individual_access).toBe(1);
  expect(commands.map((c) => c.p_preview)).toEqual([true, false]);
  expect(commands[0].p_command).toEqual(commands[1].p_command);
  await page.reload();
  await expect(
    page.getByRole("row").filter({ hasText: "SYN-WORKER · Synthetic worker" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await mkdir("docs/screenshots", { recursive: true });
  await page.screenshot({
    path: `docs/screenshots/${isMobile ? "mobile" : "desktop"}-data-setup.png`,
    fullPage: true,
  });
});
test("server and local validation block incomplete imports without any commit", async ({
  page,
}) => {
  const { commands, state } = await mock(page);
  await page.goto("/#/workspace?view=data_setup");
  await page
    .getByRole("combobox", { name: "Dataset", exact: true })
    .selectOption("items");
  let csv = csvFile([
    [...headers.items],
    [
      "",
      "0",
      "SYN-FIN",
      "Synthetic finished",
      "finished",
      "piece",
      "MISSING",
      "0",
      "true",
    ],
  ]);
  await page.getByLabel("CSV file", { exact: true }).setInputFiles({
    name: "synthetic-items.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await expect(page.getByRole("alert")).toContainText("Product SKU not found");
  await expect(
    page.getByRole("button", { name: "Commit reviewed import", exact: true }),
  ).toBeDisabled();
  expect(commands).toHaveLength(1);
  await page
    .getByRole("combobox", { name: "Dataset", exact: true })
    .selectOption("products");
  csv = csvFile([
    [...headers.products],
    ["", "0", "SYN-PRICE", "Synthetic", "250", "2e1", "", "true"],
  ]);
  await page.getByLabel("CSV file", { exact: true }).setInputFiles({
    name: "synthetic-price.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await expect(page.getByRole("alert")).toContainText("CSV record 2");
  expect(commands).toHaveLength(1);
  expect(state.imports).toHaveLength(0);
  csv = csvFile([
    [...headers.products],
    ["", "0", "SYN-PRICE", "Synthetic", "250", "20", "", "true"],
  ]);
  await page
    .getByLabel("CSV file", { exact: true })
    .setInputFiles({
      name: "synthetic-price.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csv),
    });
  await expect(
    page.getByText("Server validation passed. No changes were saved.", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(page.getByLabel("CSV file", { exact: true })).toHaveValue("");
  expect(commands).toHaveLength(2);
  expect(state.imports).toHaveLength(0);
});
test("accountant cannot view staff directory and sales cannot open the importer", async ({
  page,
}) => {
  await mock(page, "accountant");
  await page.goto("/#/workspace?view=data_setup");
  await expect(
    page.getByRole("heading", { name: "Data setup & import", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("option", { name: "Staff directory", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Staff directory", exact: true }),
  ).toHaveCount(0);
});
test("sales route is denied before setup data is requested", async ({
  page,
}) => {
  const mocked = await mock(page, "sales");
  await page.goto("/#/workspace?view=data_setup");
  await expect(
    page.getByRole("heading", { name: "Data setup & import", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: /access restricted/ }),
  ).toBeVisible();
  expect(mocked.snapshots()).toBe(0);
});
