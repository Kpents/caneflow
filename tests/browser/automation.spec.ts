import { test, expect, type Page } from "@playwright/test";
const company = "55555555-0000-4000-8000-000000000001",
  user = "55555555-0000-4000-8000-000000000010";
async function mock(
  page: Page,
  { role = "administrator", available = true, failRefresh = false } = {},
) {
  const status: any = { available, due_schedules: 0, settings: null },
    commands: any[] = [];
  let reads = 0,
    refreshFailed = false;
  const sales = {
    customers: [],
    products: [],
    invoices: [],
    receipts: [],
    accounts: [],
    settings: null,
    credits: [],
    checkouts: [],
    schedules: [],
    occurrences: [],
    inventory_enabled: true,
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
              name: "Synthetic recurring company",
              environment: "development",
            },
          },
        ],
      });
    if (path.endsWith("/sales_snapshot")) return route.fulfill({ json: sales });
    if (path.endsWith("/automation_snapshot")) {
      reads++;
      if (failRefresh && commands.length && !refreshFailed) {
        refreshFailed = true;
        return route.fulfill({
          status: 503,
          json: { message: "Synthetic status refresh unavailable" },
        });
      }
      return route.fulfill({ json: status });
    }
    if (path.endsWith("/automation_command")) {
      const body = route.request().postDataJSON(),
        c = body.p_command;
      commands.push(body);
      status.settings = {
        ...c,
        version: (status.settings?.version ?? 0) + 1,
        owner_id: user,
        last_run_at: null,
        last_status: c.enabled
          ? "Enabled; awaiting scheduled run"
          : "Paused by administrator",
        generated: 0,
      };
      return route.fulfill({ json: company });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto("/#/workspace?view=recurring");
  await expect(
    page.getByRole("heading", {
      name: "Recurring invoice drafts",
      exact: true,
    }),
  ).toBeVisible();
  return { status, commands, reads: () => reads };
}
test("administrator explicitly enables bounded draft-only generation and can pause it", async ({
  page,
}) => {
  const { commands, status } = await mock(page);
  await expect(
    page.getByText("Automatic drafts paused", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Automatic draft policy", exact: true })
    .selectOption("true");
  await page
    .getByRole("combobox", {
      name: "Maximum drafts per company check",
      exact: true,
    })
    .selectOption("2");
  await page
    .getByLabel("Administrator policy reason", { exact: true })
    .fill("Synthetic review of recurring draft automation.");
  await page.getByRole("checkbox").check();
  await page
    .getByRole("button", { name: "Save automatic draft policy", exact: true })
    .click();
  await expect(
    page.getByText("Automatic drafts enabled", { exact: true }),
  ).toBeVisible();
  expect(commands[0].p_command).toMatchObject({
    enabled: true,
    version: 0,
    max_per_run: 2,
    confirmed: true,
  });
  expect(commands[0].p_command).not.toHaveProperty("owner_id");
  await expect(page.getByRole("checkbox")).not.toBeChecked();
  await page
    .getByRole("combobox", { name: "Automatic draft policy", exact: true })
    .selectOption("false");
  await page
    .getByLabel("Administrator policy reason", { exact: true })
    .fill("Synthetic administrator paused generation.");
  await page.getByRole("checkbox").check();
  await page
    .getByRole("button", { name: "Save automatic draft policy", exact: true })
    .click();
  await expect(
    page.getByText("Automatic drafts paused", { exact: true }),
  ).toBeVisible();
  expect(status.settings.enabled).toBe(false);
  expect(commands[1].p_command.version).toBe(1);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
});
test("unavailable scheduling keeps automatic generation disabled while manual drafting remains available", async ({
  page,
}) => {
  await mock(page, { available: false });
  await expect(
    page.getByText("Automatic scheduling is unavailable.", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("option", {
      name: "Enabled — generate drafts only",
      exact: true,
    }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "New recurring schedule", exact: true }),
  ).toBeVisible();
});
test("sales cannot request administrator automation settings", async ({
  page,
}) => {
  const { reads } = await mock(page, { role: "sales" });
  await expect(
    page.getByRole("heading", {
      name: "Automatic recurring drafts",
      exact: true,
    }),
  ).toHaveCount(0);
  expect(reads()).toBe(0);
});
test("a committed policy with failed refresh requires reload and does not submit a second policy", async ({
  page,
}) => {
  const { commands } = await mock(page, { failRefresh: true });
  await page
    .getByRole("combobox", { name: "Automatic draft policy", exact: true })
    .selectOption("true");
  await page
    .getByLabel("Administrator policy reason", { exact: true })
    .fill("Synthetic reviewed activation with interrupted refresh.");
  await page.getByRole("checkbox").check();
  await page
    .getByRole("button", { name: "Save automatic draft policy", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Saved, but status refresh failed",
  );
  await expect(
    page.getByRole("button", {
      name: "Save automatic draft policy",
      exact: true,
    }),
  ).toHaveCount(0);
  expect(commands).toHaveLength(1);
  await page
    .getByRole("button", { name: "Reload automation status", exact: true })
    .click();
  await expect(
    page.getByText("Automatic drafts enabled", { exact: true }),
  ).toBeVisible();
  expect(commands).toHaveLength(1);
});
