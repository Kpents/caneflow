import { test, expect, type Page } from "@playwright/test";
const company = "77777777-0000-4000-8000-000000000001",
  user = "77777777-0000-4000-8000-000000000010",
  lot = "77777777-0000-4000-8000-000000000020",
  item = "77777777-0000-4000-8000-000000000030",
  store = "77777777-0000-4000-8000-000000000040";
async function mock(page: Page, role = "inventory") {
  const state: any = {
    locations: [
      {
        id: store,
        code: "SYN-COLD",
        name: "Synthetic cold room",
        active: true,
        version: 1,
      },
    ],
    items: [
      {
        id: item,
        name: "Synthetic bottles",
        sku: "SYN-BOTTLE",
        kind: "packaging",
        unit: "piece",
        minimum: "0",
        on_hand: "10",
        active: true,
        version: 1,
      },
    ],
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
        location_id: null,
        source_lot_id: null,
        value: role === "inventory" ? null : "5.0000",
        remaining_value: role === "inventory" ? null : "5.0000",
      },
    ],
    transfers: [],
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
              name: "Synthetic storage company",
              environment: "development",
            },
          },
        ],
      });
    if (path.endsWith("/location_snapshot")) {
      reads++;
      if (failRefresh) {
        failRefresh = false;
        return route.fulfill({
          status: 400,
          json: { message: "Synthetic status refresh failure" },
        });
      }
      return route.fulfill({ json: state });
    }
    if (path.endsWith("/location_command")) {
      const body = route.request().postDataJSON(),
        c = body.p_command;
      commands.push(body);
      if (fail) {
        fail = false;
        return route.fulfill({
          status: 400,
          json: { message: "Source quantity changed; reload" },
        });
      }
      if (c.action === "location") {
        const old = state.locations.find((l: any) => l.id === c.id);
        if (old) Object.assign(old, c, { version: old.version + 1 });
        else state.locations.push({ ...c, version: 1 });
      }
      if (c.action === "transfer") {
        const source = state.lots.find((l: any) => l.id === c.lot_id);
        source.remaining = String(
          Number(source.remaining) - Number(c.quantity),
        );
        state.lots.push({
          ...source,
          id: crypto.randomUUID(),
          event_id: c.id,
          code: c.destination_code,
          location_id: c.location_id || null,
          source_lot_id: source.id,
          quantity: c.quantity,
          remaining: c.quantity,
        });
        state.transfers.push({
          id: c.id,
          kind: "transfer",
          date: c.date,
          reference: c.reference,
          journal_id: null,
          reversal_id: null,
          transfer_reversed_on: null,
          detail: {
            source_location_id: source.location_id,
            location_id: c.location_id,
            reason: c.reason,
            consumed: [{ lot_id: source.id, quantity: c.quantity }],
            inbound: [],
          },
        });
      }
      if (c.action === "reverse_transfer") {
        state.transfers.find((t: any) => t.id === c.id).transfer_reversed_on =
          c.date;
        state.transfers.find(
          (t: any) => t.id === c.id,
        ).transfer_correction_reason = c.reason;
      }
      return route.fulfill({ json: c.id });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto("/#/workspace?view=locations");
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
async function fillMove(page: Page) {
  await page
    .getByRole("button", { name: "Transfer SYN-LOT", exact: true })
    .click();
  await page.getByLabel("Transfer reference", { exact: true }).fill("SYN-MOVE");
  await page
    .getByRole("combobox", { name: "Destination location", exact: true })
    .selectOption(store);
  await page.getByLabel("Transfer quantity", { exact: true }).fill("2");
  await page
    .getByLabel("Destination batch code", { exact: true })
    .fill("SYN-MOVED");
  await page
    .getByLabel("Transfer reason", { exact: true })
    .fill("Synthetic physical move verified");
  await page
    .getByRole("checkbox", { name: /I verified the actual physical move/ })
    .check();
}
test("inventory records a location transfer and correction with no cost controls and exports stock", async ({
  page,
}) => {
  const m = await mock(page);
  await expect(
    page.getByRole("heading", { name: "Storage locations & transfers" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Add location" })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("columnheader", { name: "Cost GHS" }),
  ).toHaveCount(0);
  await fillMove(page);
  await page
    .getByRole("button", { name: "Record transfer", exact: true })
    .click();
  await expect(page.getByText("SYN-MOVE · Recorded")).toBeVisible();
  expect(m.commands[0].p_command).toMatchObject({
    action: "transfer",
    source_location_id: null,
    location_id: store,
    expected_remaining: "10.0000",
    quantity: "2",
    confirmed: true,
  });
  expect(m.commands[0].p_command).not.toHaveProperty("cost");
  await page.getByRole("button", { name: "Correct SYN-MOVE" }).click();
  await page
    .getByLabel("Correction reason", { exact: true })
    .fill("Synthetic correction verified");
  await page
    .getByRole("checkbox", { name: "I verified the physical correction." })
    .check();
  await page
    .getByRole("button", { name: "Record transfer correction" })
    .click();
  await expect(page.getByText("SYN-MOVE · Corrected")).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export stock by location" }).click();
  expect((await download).suggestedFilename()).toBe(
    "caneflow-stock-by-location.csv",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("administrator manages versioned locations and finance sees cost", async ({
  page,
}) => {
  const m = await mock(page, "administrator");
  await page.getByRole("button", { name: "Add location" }).click();
  await page.getByLabel("Location code", { exact: true }).fill("SYN-STORE");
  await page
    .getByLabel("Location name", { exact: true })
    .fill("Synthetic actual store");
  await page.getByRole("button", { name: "Save location" }).click();
  await expect(
    page.getByText("SYN-STORE · Synthetic actual store"),
  ).toBeVisible();
  expect(m.commands[0].p_command).toMatchObject({
    action: "location",
    version: 0,
    active: true,
  });
  await page.getByRole("button", { name: "Edit SYN-STORE" }).click();
  await page
    .getByLabel("Location name", { exact: true })
    .fill("Synthetic renamed store");
  await page.getByRole("button", { name: "Save location" }).click();
  expect(m.commands[1].p_command.version).toBe(1);
  await expect(
    page.getByRole("columnheader", { name: "Cost GHS" }),
  ).toBeVisible();
});
test("stale source keeps exact retry identity and committed refresh failure requires reload", async ({
  page,
}) => {
  const m = await mock(page);
  await fillMove(page);
  m.fail();
  await page
    .getByRole("button", { name: "Record transfer", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Source quantity changed",
  );
  m.failRefresh();
  await page
    .getByRole("button", { name: "Record transfer", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Saved, but refresh failed",
  );
  expect(m.commands[0].p_key).toBe(m.commands[1].p_key);
  await expect(
    page.getByRole("button", { name: "Record transfer", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Reload storage" }).click();
  await expect(page.getByText("SYN-MOVE · Recorded")).toBeVisible();
  expect(m.commands).toHaveLength(2);
});
test("sales cannot open inventory transfer records", async ({ page }) => {
  const m = await mock(page, "sales");
  await expect(
    page.getByRole("heading", { name: /access restricted/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Storage locations & transfers" }),
  ).toHaveCount(0);
  expect(m.reads()).toBe(0);
  expect(m.commands).toHaveLength(0);
});
