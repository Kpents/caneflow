import { test, expect, type Page } from "@playwright/test";
const company = "99999999-0000-4000-8000-000000000001",
  actor = "99999999-0000-4000-8000-000000000010",
  raw = "99999999-0000-4000-8000-000000000020",
  pack = "99999999-0000-4000-8000-000000000021",
  recipe = "99999999-0000-4000-8000-000000000030",
  expense = "99999999-0000-4000-8000-000000000040";
async function mock(page: Page, role = "administrator", existing = false) {
  const finance = role === "administrator" || role === "accountant";
  const r = {
    id: recipe,
    name: "Synthetic WIP recipe",
    version: 1,
    active: true,
    inputs: [
      { item_id: raw, quantity: "0.25" },
      { item_id: pack, quantity: "1" },
    ],
  };
  const state: any = {
    configured: true,
    settings: finance ? { version: 1, wip_account: crypto.randomUUID() } : null,
    control: finance
      ? { expected: "0.0000", ledger: "0.0000", difference: "0.0000" }
      : null,
    jobs: existing
      ? [
          {
            id: crypto.randomUUID(),
            reference: "SYN-WIP-TEST",
            date: "2026-12-24",
            recipe_snapshot: r,
            planned_quantity: 4,
            location_id: null,
            state: "open",
            version: 1,
            cost: finance ? "4.0000" : null,
            notes: "Synthetic issued materials",
          },
        ]
      : [],
    pools: [],
    allocations: [],
    operations: {
      recipes: [r],
      items: [
        { id: raw, name: "Synthetic cane" },
        { id: pack, name: "Synthetic bottles" },
      ],
      locations: [],
      accounts: [],
      events: finance
        ? [
            {
              id: expense,
              kind: "expense",
              reference: "SYN-LABOUR-BILL",
              amount: "9.0000",
              reversal_id: null,
            },
          ]
        : [],
      lots: [],
      products: [],
      suppliers: [],
      settings: null,
    },
  };
  const commands: any[] = [];
  let reads = 0,
    fail = false,
    refreshFail = false;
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
              name: "Synthetic WIP company",
              environment: "development",
            },
          },
        ],
      });
    if (path.endsWith("/wip_snapshot")) {
      reads++;
      if (refreshFail) {
        refreshFail = false;
        return route.fulfill({
          status: 400,
          json: { message: "Synthetic status refresh failure" },
        });
      }
      return route.fulfill({ json: state });
    }
    if (path.endsWith("/wip_command")) {
      const body = route.request().postDataJSON(),
        c = body.p_command;
      commands.push(body);
      if (fail) {
        fail = false;
        return route.fulfill({
          status: 400,
          json: { message: "Synthetic command retry required" },
        });
      }
      let job = state.jobs.find((j: any) => j.id === c.id);
      if (c.action === "start") {
        job = {
          id: c.id,
          reference: c.reference,
          date: c.date,
          recipe_snapshot: r,
          planned_quantity: Number(c.planned_quantity),
          location_id: c.location_id || null,
          state: "open",
          version: 1,
          cost: finance ? "4.0000" : null,
          notes: c.reason,
        };
        state.jobs.push(job);
      } else if (c.action === "pool") {
        state.pools.push({
          id: c.id,
          expense_id: expense,
          expense_reference: "SYN-LABOUR-BILL",
          category: c.category,
          total_minutes: Number(c.total_minutes),
          used_minutes: 0,
          total_cost: "9.0000",
          allocated: "0.0000",
        });
      } else if (c.action === "allocate") {
        job.version++;
        job.cost = "7.0000";
        state.pools[0].used_minutes = 30;
        state.pools[0].allocated = "3.0000";
        state.allocations.push({
          id: crypto.randomUUID(),
          job_id: job.id,
          pool_id: c.pool_id,
          date: c.date,
          minutes: c.minutes,
          amount: "3.0000",
          reversal_id: null,
          notes: c.reason,
        });
      } else if (c.action === "finish") {
        job.version++;
        job.state = "completed";
      } else if (c.action === "reopen") {
        job.version++;
        job.state = "open";
      } else if (c.action === "scrap") {
        job.version++;
        job.state = "scrapped";
      }
      if (finance) {
        const total = state.jobs
          .filter((j: any) => j.state === "open")
          .reduce((n: number, j: any) => n + Number(j.cost), 0)
          .toFixed(4);
        state.control = {
          expected: total,
          ledger: total,
          difference: "0.0000",
        };
      }
      return route.fulfill({ json: c.id });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto("/#/workspace?view=wip");
  return {
    state,
    commands,
    reads: () => reads,
    fail: () => {
      fail = true;
    },
    failRefresh: () => {
      refreshFail = true;
    },
  };
}
async function confirm(
  page: Page,
  reason = "Synthetic reviewed actual WIP facts",
) {
  await page.getByLabel("Reviewed WIP reason", { exact: true }).fill(reason);
  await page
    .getByRole("checkbox", { name: /I verified the actual quantities/ })
    .check();
  await page
    .getByRole("button", { name: "Save WIP action", exact: true })
    .click();
}
async function fillStart(page: Page) {
  await page
    .getByRole("button", { name: "Start WIP job", exact: true })
    .click();
  await page.getByLabel("Job reference", { exact: true }).fill("SYN-WIP-TEST");
  await page
    .getByRole("combobox", { name: "Reviewed recipe", exact: true })
    .selectOption(recipe);
  await page.getByLabel("Planned output bottles", { exact: true }).fill("4");
  await page
    .getByLabel("Actual issued Synthetic cane", { exact: true })
    .fill("1");
  await page
    .getByLabel("Actual issued Synthetic bottles", { exact: true })
    .fill("4");
  await page.getByLabel("WIP posting date", { exact: true }).fill("2026-12-24");
}
async function finish(page: Page) {
  await page
    .getByRole("button", { name: "Finish SYN-WIP-TEST", exact: true })
    .click();
  await page
    .getByLabel("Finished batch reference", { exact: true })
    .fill("SYN-WIP-FINISHED");
  await page
    .getByLabel("Finished lot code", { exact: true })
    .fill("SYN-WIP-LOT");
  await page
    .getByLabel("Actual finished expiry", { exact: true })
    .fill("2026-12-31");
  await confirm(page);
}
test("finance issues materials, reserves recorded labour cost, allocates minutes, completes and controls WIP corrections", async ({
  page,
}) => {
  const m = await mock(page);
  await fillStart(page);
  await confirm(page);
  await expect(
    page.getByRole("heading", { name: "SYN-WIP-TEST · open", exact: true }),
  ).toBeVisible();
  expect(m.commands[0].p_command).toMatchObject({
    action: "start",
    planned_quantity: "4",
    inputs: [
      { item_id: raw, quantity: "1" },
      { item_id: pack, quantity: "4" },
    ],
  });
  await page
    .getByRole("button", { name: "Review expense cost pool", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "Recorded source expense", exact: true })
    .selectOption(expense);
  await page
    .getByLabel("Total reviewed allocation minutes", { exact: true })
    .fill("90");
  await confirm(page);
  await page
    .getByRole("button", { name: "Allocate to SYN-WIP-TEST", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "Reviewed cost pool", exact: true })
    .selectOption(m.state.pools[0].id);
  await page
    .getByLabel("Actual reviewed job minutes", { exact: true })
    .fill("30");
  await confirm(page);
  await expect(
    page.getByText("Recorded job cost GHS 7.0000", { exact: true }),
  ).toBeVisible();
  expect(m.commands[2].p_command).toMatchObject({
    action: "allocate",
    version: 1,
    minutes: "30",
  });
  expect(m.commands[2].p_command).not.toHaveProperty("amount");
  await finish(page);
  await expect(
    page.getByRole("heading", {
      name: "SYN-WIP-TEST · completed",
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Reopen SYN-WIP-TEST", exact: true })
    .click();
  await confirm(page);
  await page
    .getByRole("button", { name: "Write off SYN-WIP-TEST", exact: true })
    .click();
  await expect(
    page.getByText(/Consumed materials are not restored/),
  ).toBeVisible();
  await confirm(page);
  await expect(
    page.getByRole("heading", { name: "SYN-WIP-TEST · scrapped", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("production completes permitted WIP work without accessing expense pools or costs", async ({
  page,
}) => {
  const m = await mock(page, "production", true);
  await expect(
    page.getByRole("heading", { name: "WIP & labour allocation", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Review expense cost pool" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "WIP ledger control" }),
  ).toHaveCount(0);
  await expect(page.getByText(/Recorded job cost/)).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Write off SYN-WIP-TEST" }),
  ).toHaveCount(0);
  await finish(page);
  expect(m.commands[0].p_command).toMatchObject({
    action: "finish",
    version: 1,
    output_quantity: "4",
  });
  await expect(
    page.getByRole("heading", {
      name: "SYN-WIP-TEST · completed",
      exact: true,
    }),
  ).toBeVisible();
});
test("WIP command retries preserve identity and saved refresh failure requires reload", async ({
  page,
}) => {
  const m = await mock(page);
  await fillStart(page);
  m.fail();
  await confirm(page);
  await expect(page.getByRole("alert")).toContainText("retry required");
  m.failRefresh();
  await page
    .getByRole("button", { name: "Save WIP action", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Saved, but refresh failed",
  );
  expect(m.commands[0].p_key).toBe(m.commands[1].p_key);
  await expect(
    page.getByRole("button", { name: "Save WIP action", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Reload WIP", exact: true }).click();
  expect(m.state.jobs).toHaveLength(1);
  expect(m.commands).toHaveLength(2);
});
for (const role of ["sales", "inventory"])
  test(`${role} cannot request WIP data`, async ({ page }) => {
    const m = await mock(page, role);
    await expect(
      page.getByRole("heading", { name: /access restricted/ }),
    ).toBeVisible();
    expect(m.reads()).toBe(0);
  });
