import { test, expect, type Page } from "@playwright/test";
const company = "88888888-0000-4000-8000-000000000001",
  user = "88888888-0000-4000-8000-000000000010",
  batch = "88888888-0000-4000-8000-000000000020",
  cane = "88888888-0000-4000-8000-000000000030",
  ginger = "88888888-0000-4000-8000-000000000040";
async function mock(page: Page, role = "production") {
  const state: any = {
    batches: [
      {
        id: batch,
        reference: "SYN-MEASURED-BATCH",
        date: "2026-12-24",
        reversed: false,
        reversed_on: null,
        inputs: [
          {
            item_id: cane,
            name: "Synthetic cane",
            sku: "SYN-CANE",
            kind: "raw",
            unit: "kg",
            quantity: "1",
          },
          {
            item_id: ginger,
            name: "Synthetic ginger",
            sku: "SYN-GINGER",
            kind: "raw",
            unit: "kg",
            quantity: "0.1",
          },
        ],
      },
    ],
    measurements: [],
  };
  const commands: any[] = [];
  let reads = 0,
    fail = false,
    failRefresh = false;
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
              name: "Synthetic measured company",
              environment: "development",
            },
          },
        ],
      });
    if (path.endsWith("/measurement_snapshot")) {
      reads++;
      if (failRefresh) {
        failRefresh = false;
        return route.fulfill({
          status: 400,
          json: { message: "Synthetic refresh failure" },
        });
      }
      return route.fulfill({ json: state });
    }
    if (path.endsWith("/measurement_command")) {
      const body = route.request().postDataJSON(),
        c = body.p_command;
      commands.push(body);
      if (fail) {
        fail = false;
        return route.fulfill({
          status: 400,
          json: { message: "Synthetic temporary command failure" },
        });
      }
      const last = state.measurements
        .filter((m: any) => m.batch_id === c.batch_id)
        .sort((a: any, b: any) => b.version - a.version)[0];
      state.measurements.push({
        ...last,
        id: c.id,
        batch_id: c.batch_id,
        version: c.version + 1,
        previous_id: last?.id ?? null,
        state: c.action === "withdraw" ? "withdrawn" : "recorded",
        batch_reference: "SYN-MEASURED-BATCH",
        batch_date: "2026-12-24",
        cane_inputs: [
          {
            item_id: cane,
            name: "Synthetic cane",
            sku: "SYN-CANE",
            quantity: "1",
            unit: "kg",
          },
        ],
        cane_kg: "1.0000",
        extracted_litres: c.extracted_litres ?? last.extracted_litres,
        started_at: c.started_at ?? last.started_at,
        ended_at: c.ended_at ?? last.ended_at,
        duration_seconds: 1800,
        reason: c.reason,
        recorded_by: user,
        recorded_at: "2026-12-24T09:00:00Z",
      });
      return route.fulfill({ json: c.id });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto("/#/workspace?view=measurements");
  return {
    state,
    commands,
    reads: () => reads,
    fail: () => {
      fail = true;
    },
    failRefresh: () => {
      failRefresh = true;
    },
  };
}
async function fill(page: Page) {
  await page.getByLabel("Batch dates from", { exact: true }).fill("2026-12-01");
  await page.getByLabel("Batch dates to", { exact: true }).fill("2026-12-24");
  await page
    .getByRole("combobox", { name: "Production batch", exact: true })
    .selectOption(batch);
  await page
    .getByRole("checkbox", {
      name: "Synthetic cane · 1 kg actually consumed",
      exact: true,
    })
    .check();
  await page
    .getByLabel("Measured extracted juice (litres)", { exact: true })
    .fill("0.5");
  await page
    .getByLabel("Run start (UTC / Ghana)", { exact: true })
    .fill("2026-12-24T08:00:00");
  await page
    .getByLabel("Run end (UTC / Ghana)", { exact: true })
    .fill("2026-12-24T08:30:00");
  await page
    .getByLabel("Measurement or correction reason", { exact: true })
    .fill("Synthetic actual juice and time verified");
  await page
    .getByRole("checkbox", { name: /I verified all selected cane/ })
    .check();
}
test("production records selected cane, UTC time and measured juice, revises and withdraws immutable history", async ({
  page,
}) => {
  const m = await mock(page);
  await expect(
    page.getByRole("heading", { name: "Measured yield & production time" }),
  ).toBeVisible();
  await fill(page);
  await expect(
    page.getByRole("checkbox", {
      name: "Synthetic ginger · 0.1 kg actually consumed",
      exact: true,
    }),
  ).not.toBeChecked();
  await page
    .getByRole("button", { name: "Save measured run", exact: true })
    .click();
  await expect(page.getByText("0.5000 L/kg", { exact: true })).toBeVisible();
  expect(m.commands[0].p_command).toMatchObject({
    action: "record",
    cane_item_ids: [cane],
    started_at: "2026-12-24T08:00:00Z",
    ended_at: "2026-12-24T08:30:00Z",
    extracted_litres: "0.5",
    version: 0,
  });
  expect(m.commands[0].p_command).not.toHaveProperty("cane_kg");
  await page.getByRole("button", { name: "Revise SYN-MEASURED-BATCH" }).click();
  await page
    .getByLabel("Measured extracted juice (litres)", { exact: true })
    .fill("0.7");
  await page
    .getByLabel("Measurement or correction reason", { exact: true })
    .fill("Synthetic corrected measuring vessel");
  await page
    .getByRole("checkbox", { name: /I verified all selected cane/ })
    .check();
  await page
    .getByRole("button", { name: "Save measured run", exact: true })
    .click();
  await expect(page.getByText("0.7000 L/kg", { exact: true })).toBeVisible();
  expect(m.commands[1].p_command.version).toBe(1);
  await page
    .getByRole("button", { name: "Withdraw SYN-MEASURED-BATCH" })
    .click();
  await page
    .getByLabel("Withdrawal reason", { exact: true })
    .fill("Synthetic reading withdrawn for review");
  await page
    .getByRole("checkbox", { name: "I reviewed this measurement withdrawal." })
    .check();
  await page
    .getByRole("button", { name: "Confirm measurement withdrawal" })
    .click();
  await expect(
    page.getByText(/0 measured batches · 1 without a current measurement/),
  ).toBeVisible();
  expect(m.state.measurements).toHaveLength(3);
  await page
    .getByText("Revision history for SYN-MEASURED-BATCH", { exact: true })
    .click();
  await expect(
    page.getByText("Synthetic actual juice and time verified", { exact: true }),
  ).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export measured runs CSV" }).click();
  expect((await download).suggestedFilename()).toBe(
    "caneflow-measured-production.csv",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("a failed command retains retry identity and a committed refresh failure requires explicit reload", async ({
  page,
}) => {
  const m = await mock(page);
  await fill(page);
  m.fail();
  await page
    .getByRole("button", { name: "Save measured run", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "temporary command failure",
  );
  m.failRefresh();
  await page
    .getByRole("button", { name: "Save measured run", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Saved, but refresh failed",
  );
  expect(m.commands[0].p_key).toBe(m.commands[1].p_key);
  await expect(
    page.getByRole("button", { name: "Save measured run", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Reload measurements" }).click();
  await expect(page.getByText("0.5000 L/kg", { exact: true })).toBeVisible();
  expect(m.commands).toHaveLength(2);
});
for (const role of ["sales", "inventory"])
  test(`${role} cannot request physical manufacturing measurements`, async ({
    page,
  }) => {
    const m = await mock(page, role);
    await expect(
      page.getByRole("heading", { name: /access restricted/ }),
    ).toBeVisible();
    expect(m.reads()).toBe(0);
    expect(m.commands).toHaveLength(0);
  });
