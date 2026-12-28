import { test, expect, type Page } from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";
const company = "66666666-0000-4000-8000-000000000001",
  user = "66666666-0000-4000-8000-000000000010",
  worker = "66666666-0000-4000-8000-000000000011",
  lot = "66666666-0000-4000-8000-000000000020",
  item = "66666666-0000-4000-8000-000000000030",
  expense = "66666666-0000-4000-8000-000000000040";
async function mock(
  page: Page,
  role = "inventory",
  existing = false,
  own = false,
) {
  const record: any = {
    id: crypto.randomUUID(),
    reference: "SYN-COUNT",
    date: "2026-12-24",
    notes: "Synthetic independently reported count",
    lines: [
      {
        lot_id: lot,
        item_id: item,
        code: "SYN-LOT",
        expiry: "2099-12-31",
        expected_remaining: "10.0000",
        expected_value: "5.0000",
        counted: "12",
      },
    ],
    state: "submitted",
    version: 2,
    reported_by: own ? user : worker,
    submitted_by: own ? user : worker,
    reviewed_by: null,
    review_note: null,
    event_id: null,
  };
  const state: any = {
    counts: existing ? [record] : [],
    lots: [
      {
        id: lot,
        item_id: item,
        event_id: crypto.randomUUID(),
        code: "SYN-LOT",
        received_on: "2026-12-24",
        expires_on: "2099-12-31",
        quantity: "10.0000",
        remaining: "10.0000",
        value: role === "inventory" ? null : "5.0000",
        remaining_value: role === "inventory" ? null : "5.0000",
      },
    ],
    items: [
      {
        id: item,
        name: "Synthetic bottles",
        sku: "SYN-PACK",
        unit: "piece",
        kind: "packaging",
        product_id: null,
        minimum: "0",
        on_hand: "10.0000",
        active: true,
        version: 1,
      },
    ],
    accounts:
      role === "inventory"
        ? []
        : [
            {
              id: expense,
              code: "5000",
              name: "Synthetic count variance",
              kind: "Expense",
            },
          ],
    actor_id: user,
    settings: role === "inventory" ? null : { variance_account: expense },
  };
  const commands: any[] = [];
  let snapshots = 0,
    fail = false;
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
              name: "Synthetic counted company",
              environment: "development",
            },
          },
        ],
      });
    if (path.endsWith("/count_snapshot")) {
      snapshots++;
      return route.fulfill({ json: state });
    }
    if (path.endsWith("/count_command")) {
      const body = route.request().postDataJSON(),
        c = body.p_command;
      commands.push(body);
      if (fail) {
        fail = false;
        return route.fulfill({
          status: 400,
          json: {
            code: "P0001",
            message:
              "Stock quantity or cost changed; withdraw and recount before approval",
          },
        });
      }
      if (c.action === "save")
        state.counts.push({
          ...record,
          ...c,
          lines: c.lines.map((l: any) => ({
            ...l,
            item_id: item,
            code: "SYN-LOT",
            expiry: "2099-12-31",
          })),
          reported_by: user,
          submitted_by: null,
          state: "draft",
          version: 1,
        });
      else if (c.action === "settings")
        state.settings = { variance_account: c.variance_account };
      else {
        const r = state.counts.find((r: any) => r.id === c.id);
        r.version++;
        if (c.action === "submit") {
          r.state = "submitted";
          r.submitted_by = user;
        } else if (c.action === "approve") {
          r.state = "posted";
          r.reviewed_by = user;
          r.review_note = c.reason;
          r.event_id = crypto.randomUUID();
          r.lines[0].adjustment = "2.0000";
          r.lines[0].cost = "1.0000";
        } else {
          r.state = c.action === "cancel" ? "cancelled" : "reversed";
          r.review_note = c.reason;
        }
      }
      return route.fulfill({ json: c.id });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto("/#/workspace?view=counts");
  return {
    state,
    commands,
    snapshots: () => snapshots,
    failNext: () => {
      fail = true;
    },
  };
}
test("inventory saves and submits a physical count without finance cost or approval controls", async ({
  page,
}) => {
  const { commands } = await mock(page);
  await page
    .getByRole("button", { name: "New physical count", exact: true })
    .click();
  await page.getByLabel("Count reference", { exact: true }).fill("SYN-COUNT");
  await page
    .getByRole("combobox", { name: "Lot 1", exact: true })
    .selectOption(lot);
  await page
    .getByLabel("Physical quantity for lot 1", { exact: true })
    .fill("8");
  await page
    .getByLabel("Physical count notes", { exact: true })
    .fill("Synthetic physical shortage counted in base pieces.");
  await page.getByRole("checkbox").check();
  await page
    .getByRole("button", { name: "Save count draft", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "SYN-COUNT · draft", exact: true }),
  ).toBeVisible();
  expect(commands[0].p_command.lines).toEqual([
    { lot_id: lot, expected_remaining: "10.0000", counted: "8" },
  ]);
  expect(commands[0].p_command).not.toHaveProperty("reported_by");
  await page
    .getByRole("button", { name: "Submit SYN-COUNT", exact: true })
    .click();
  await page.getByRole("checkbox").check();
  await page
    .getByRole("button", { name: "Confirm count submission", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "SYN-COUNT · submitted", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Review SYN-COUNT", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Count variance mapping", exact: true }),
  ).toHaveCount(0);
  const waiting = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Export count CSV", exact: true })
    .click();
  const file = await waiting;
  expect(await readFile((await file.path())!, "utf8")).toContain(
    "Synthetic physical shortage",
  );
});
test("a different finance reviewer prices found stock and records an independent approval", async ({
  page,
  isMobile,
}) => {
  const { commands } = await mock(page, "administrator", true);
  await page
    .getByRole("button", { name: "Review SYN-COUNT", exact: true })
    .click();
  await page
    .getByLabel("Reviewed unit cost for SYN-LOT", { exact: true })
    .fill("0.5");
  await page
    .getByLabel("Count review reason", { exact: true })
    .fill("Synthetic independent physical and cost review.");
  await page.getByRole("checkbox").check();
  await page
    .getByRole("button", { name: "Approve reviewed adjustment", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "SYN-COUNT · posted", exact: true }),
  ).toBeVisible();
  expect(commands[0].p_command).toMatchObject({
    action: "approve",
    version: 2,
    gain_costs: [{ lot_id: lot, unit_cost: "0.5" }],
    confirmed: true,
  });
  await expect(
    page.getByRole("button", { name: "Save count mapping", exact: true }),
  ).toBeDisabled();
  await page.getByText("Count lines for SYN-COUNT", { exact: true }).click();
  await expect(page.getByText(/adjustment value GHS 1.0000/)).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page
    .getByRole("heading", { name: "Stock counts & adjustments", exact: true })
    .click();
  await mkdir("docs/screenshots", { recursive: true });
  await page.screenshot({
    path: `docs/screenshots/stock-counts-${isMobile ? "mobile" : "desktop"}.png`,
    fullPage: true,
  });
});
test("self-review is unavailable and stale approvals remain unposted", async ({
  page,
}) => {
  await mock(page, "administrator", true, true);
  await expect(
    page.getByText(
      "Another administrator or accountant must review your count.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Review SYN-COUNT", exact: true }),
  ).toHaveCount(0);
});
test("server revalidation failure leaves an independent review open without an adjustment", async ({
  page,
}) => {
  const { state, failNext } = await mock(page, "accountant", true);
  await page
    .getByRole("button", { name: "Review SYN-COUNT", exact: true })
    .click();
  await page
    .getByLabel("Reviewed unit cost for SYN-LOT", { exact: true })
    .fill("0.5");
  await page
    .getByLabel("Count review reason", { exact: true })
    .fill("Synthetic count changed while waiting for review.");
  await page.getByRole("checkbox").check();
  failNext();
  await page
    .getByRole("button", { name: "Approve reviewed adjustment", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("withdraw and recount");
  expect(state.counts[0].state).toBe("submitted");
});
test("sales cannot request stock count data", async ({ page }) => {
  const { snapshots } = await mock(page, "sales");
  await expect(
    page.getByRole("heading", { name: /access restricted/ }),
  ).toBeVisible();
  expect(snapshots()).toBe(0);
});
