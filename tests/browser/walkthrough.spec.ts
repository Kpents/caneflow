import { test, expect, type Page } from "@playwright/test";
const company = "aaaaaaa1-0000-4000-8000-000000000001",
  actor = "aaaaaaa1-0000-4000-8000-000000000010";
async function mock(page: Page, role = "production") {
  let writes = 0;
  const payload = Buffer.from(
    JSON.stringify({ sub: actor, exp: 4102444800, role: "authenticated" }),
  ).toString("base64url");
  await page.addInitScript(
    ({ actor, payload }) =>
      localStorage.setItem(
        "sb-caneflow-test-auth-token",
        JSON.stringify({
          access_token: `eyJhbGciOiJIUzI1NiJ9.${payload}.synthetic`,
          refresh_token: "synthetic-refresh",
          expires_at: 4102444800,
          expires_in: 3600,
          token_type: "bearer",
          user: {
            id: actor,
            email: "synthetic@example.invalid",
            aud: "authenticated",
            app_metadata: {},
            user_metadata: {},
            created_at: "2026-12-24T00:00:00Z",
          },
        }),
      ),
    { actor, payload },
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
              name: "Synthetic walkthrough company",
              environment: "development",
            },
          },
        ],
      });
    if (path.includes("_command")) writes++;
    if (path.endsWith("/wip_snapshot"))
      return route.fulfill({
        json: {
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
          configured: false,
          settings: null,
          control: null,
          jobs: [],
          pools: [],
          allocations: [],
        },
      });
    if (path.endsWith("/operation_snapshot"))
      return route.fulfill({
        json: {
          suppliers: [],
          items: [],
          lots: [],
          recipes: [],
          events: [],
          settings: null,
          accounts: [],
          products: [],
        },
      });
    return route.fulfill({ json: [] });
  });
  await page.goto("/#/workspace?view=inventory");
  return { writes: () => writes };
}
test("production follows a role-aware guide across navigation without creating records or acceptance results", async ({
  page,
}) => {
  const m = await mock(page);
  await page
    .getByRole("button", { name: "Start walkthrough", exact: true })
    .click();
  const guide = page.getByRole("region", { name: "App walkthrough" });
  await expect(guide).toBeVisible();
  await expect(
    guide.getByRole("heading", { name: "Know your workspace", exact: true }),
  ).toBeVisible();
  await expect(
    guide.getByRole("button", { name: "Previous step" }),
  ).toBeDisabled();
  await guide.getByRole("button", { name: "Next step", exact: true }).click();
  await expect(
    guide.getByRole("heading", { name: "Locate and inspect physical stock" }),
  ).toBeVisible();
  await guide.getByRole("link", { name: "Open step module" }).click();
  await expect(page).toHaveURL(/view=inventory/);
  await expect(
    guide.getByRole("heading", { name: "Locate and inspect physical stock" }),
  ).toBeVisible();
  await guide
    .getByRole("combobox", { name: "Walkthrough step" })
    .selectOption({ label: "3. Use the staged WIP workflow" });
  await expect(
    guide.getByText(/Finance reviews recorded labour/),
  ).toBeVisible();
  await guide.getByRole("link", { name: "Open step module" }).click();
  await expect(page).toHaveURL(/view=wip/);
  await expect(
    page.getByRole("heading", { name: "WIP & labour allocation", exact: true }),
  ).toBeVisible();
  const options = await guide
    .getByRole("combobox", { name: "Walkthrough step" })
    .locator("option")
    .allTextContents();
  await guide
    .getByRole("combobox", { name: "Walkthrough step" })
    .selectOption(String(options.length - 1));
  await guide.getByRole("button", { name: "Finish walkthrough" }).click();
  await expect(
    guide.getByRole("heading", { name: "Walkthrough finished" }),
  ).toBeVisible();
  await expect(
    guide.getByText(/No acceptance result or launch approval was created/),
  ).toBeVisible();
  await guide.getByRole("button", { name: "Restart walkthrough" }).click();
  await expect(
    guide.getByRole("heading", { name: "Know your workspace" }),
  ).toBeVisible();
  expect(m.writes()).toBe(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("inventory guide offers counts/transfers, omits finance/WIP and can be closed and restarted", async ({
  page,
}) => {
  const m = await mock(page, "inventory");
  await page
    .getByRole("button", { name: "Start walkthrough", exact: true })
    .click();
  const guide = page.getByRole("region", { name: "App walkthrough" });
  await expect(
    guide.getByRole("heading", { name: "Know your workspace", exact: true }),
  ).toBeVisible();
  const text = await guide
    .getByRole("combobox", { name: "Walkthrough step" })
    .locator("option")
    .allTextContents();
  expect(text.join(" ")).toContain("Count stock with independent review");
  expect(text.join(" ")).not.toContain("WIP workflow");
  expect(text.join(" ")).not.toContain("recoverable export");
  await guide.getByRole("button", { name: "Close guide" }).click();
  await expect(guide).toHaveCount(0);
  await page
    .getByRole("button", { name: "Start walkthrough", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Know your workspace" }),
  ).toBeVisible();
  expect(m.writes()).toBe(0);
});
