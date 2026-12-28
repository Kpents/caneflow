import { test, expect, type Page } from "@playwright/test";
import { readFile, mkdir } from "node:fs/promises";
const company = "88888888-0000-4000-8000-000000000001",
  user = "88888888-0000-4000-8000-000000000010";
async function mock(page: Page, role = "administrator", existing = false) {
  const cases = [
    {
      key: "setup",
      title: "Review staff-maintained setup",
      role: "administrator",
      kind: "setup",
      view: "data_setup",
      steps: "Review approved active records and account mappings.",
      expected: "Approved records and open periods are present.",
    },
    {
      key: "access_sales",
      title: "Check sales access boundaries",
      role: "sales",
      kind: "observation",
      view: "sales",
      steps: "Check allowed work and protected finance boundaries.",
      expected: "Sales work is available and finance actions are denied.",
    },
  ];
  const state: any = {
    runs: [],
    run: null,
    cases,
    results: [],
    issues: [],
    sources: {},
    gate: {
      ready: false,
      covered: 0,
      total: 12,
      blockers: ["Required staff results are missing"],
      open_major: 0,
      open_minor: 0,
      devices: [],
    },
  };
  const commands: any[] = [];
  const run = {
    id: crypto.randomUUID(),
    title: "Synthetic staff pilot",
    build: "development-server",
    test_from: "2026-12-24",
    state: "open",
    version: 1,
    created_at: "2026-12-28T12:00:00Z",
    closed_at: null,
  };
  if (existing) {
    state.run = run;
    state.runs = [run];
  }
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
              name: "Synthetic acceptance company",
              environment: "development",
            },
          },
        ],
      });
    if (path.endsWith("/acceptance_snapshot"))
      return route.fulfill({
        json: {
          ...state,
          cases: cases.filter(
            (c) => role === "administrator" || c.role === role,
          ),
        },
      });
    if (path.endsWith("/acceptance_command")) {
      const body = route.request().postDataJSON(),
        c = body.p_command;
      commands.push(body);
      if (c.action === "create") {
        state.run = { ...run, ...c };
        state.runs = [state.run];
      }
      if (c.action === "result")
        state.results.push({
          ...c,
          attempt: state.results.length + 1,
          tester_id: user,
          tester_role: role,
          evidence: { reported: true, valid: true },
          created_at: "2026-12-28T12:01:00Z",
        });
      if (c.action === "issue_open")
        state.issues.push({
          ...c,
          status: "open",
          version: 1,
          reporter_id: user,
          resolution: "",
          created_at: "2026-12-28T12:02:00Z",
        });
      if (c.action === "close")
        return route.fulfill({
          status: 400,
          json: {
            message: "Staff acceptance is incomplete: required roles must pass",
            code: "P0001",
          },
        });
      return route.fulfill({ json: c.id });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto("/#/workspace?view=acceptance");
  await expect(
    page.getByRole("heading", {
      name: "Staff acceptance testing",
      exact: true,
    }),
  ).toBeVisible();
  return { state, commands };
}
test("administrator prepares a run and guide, labels rehearsals and preserves incomplete closure", async ({
  page,
}) => {
  const { commands, state } = await mock(page);
  await page
    .getByRole("button", { name: "Start acceptance run", exact: true })
    .click();
  await page
    .getByLabel("Run title", { exact: true })
    .fill("Synthetic staff pilot");
  await page
    .getByRole("button", { name: "Create acceptance run", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Synthetic staff pilot", exact: true }),
  ).toBeVisible();
  expect(commands[0].p_command.build).toBe("development-server");
  const waiting = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Download staff test guide", exact: true })
    .click();
  const download = await waiting;
  expect(await readFile((await download.path())!, "utf8")).toContain(
    "Administrator acceptance closes this internal pilot record",
  );
  await page
    .getByRole("button", {
      name: "Rehearse Check sales access boundaries",
      exact: true,
    })
    .click();
  await expect(
    page.getByText(
      /Your recorded role: administrator · ADMINISTRATOR REHEARSAL/,
    ),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Cancel acceptance editor", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Review and close run", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "Review decision", exact: true })
    .selectOption("accepted");
  await page
    .getByLabel("Reviewer conclusion", { exact: true })
    .fill("Synthetic incomplete review must be rejected by the server.");
  await page.getByRole("checkbox").check();
  await page
    .getByRole("button", { name: "Close acceptance run", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Staff acceptance is incomplete",
  );
  expect(state.run.state).toBe("open");
});
test("sales records real observations, reports issues and exports only its visible history", async ({
  page,
  isMobile,
}) => {
  const { commands, state } = await mock(page, "sales", true);
  await expect(
    page.getByRole("button", { name: "Start acceptance run", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Review and close run", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", {
      name: "Review staff-maintained setup",
      exact: true,
    }),
  ).toHaveCount(0);
  await page
    .getByRole("button", {
      name: "Record Check sales access boundaries",
      exact: true,
    })
    .click();
  await page
    .getByRole("combobox", { name: "Observed outcome", exact: true })
    .selectOption("blocked");
  await page
    .getByRole("combobox", { name: "Device type", exact: true })
    .selectOption(isMobile ? "mobile" : "desktop");
  await page
    .getByLabel("Device and browser", { exact: true })
    .fill("Synthetic Chromium test device");
  await page
    .getByLabel("Actual observations and evidence notes", { exact: true })
    .fill(
      "Synthetic observation: test blocked pending approved staff records.",
    );
  await page
    .getByRole("button", { name: "Save observed result", exact: true })
    .click();
  await expect(
    page.getByText("Latest attempt 1: blocked (sales)", { exact: false }),
  ).toBeVisible();
  expect(commands[0].p_command).not.toHaveProperty("tester_id");
  expect(commands[0].p_command).not.toHaveProperty("tester_role");
  await page
    .getByRole("button", {
      name: "Report issue for Check sales access boundaries",
      exact: true,
    })
    .click();
  await page
    .getByLabel("Issue title", { exact: true })
    .fill("Synthetic missing staff data");
  await page
    .getByLabel("Steps, expected and actual result", { exact: true })
    .fill(
      "Synthetic reproduction: approved records are required for this case.",
    );
  await page
    .getByRole("button", { name: "Save acceptance issue", exact: true })
    .click();
  await expect(
    page.getByRole("heading", {
      name: "Synthetic missing staff data · major · open",
      exact: true,
    }),
  ).toBeVisible();
  expect(state.results).toHaveLength(1);
  const waiting = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Export visible acceptance CSV", exact: true })
    .click();
  const download = await waiting;
  const csv = await readFile((await download.path())!, "utf8");
  expect(csv).toContain("access_sales");
  expect(csv).not.toContain("receivables_difference");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page
    .getByRole("heading", { name: "Staff acceptance testing", exact: true })
    .click();
  await mkdir("docs/screenshots", { recursive: true });
  await page.screenshot({
    path: `docs/screenshots/staff-acceptance-${isMobile ? "mobile" : "desktop"}.png`,
    fullPage: true,
  });
});
test("build changes disable new results and a failed read requires explicit reload", async ({
  page,
}) => {
  const { state } = await mock(page, "administrator", true);
  state.run.build = "old-build";
  await page
    .getByRole("button", { name: "Reload acceptance", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("app build differs");
  await expect(
    page.getByRole("button", {
      name: "Rehearse Check sales access boundaries",
      exact: true,
    }),
  ).toBeDisabled();
  await page.route("**/rest/v1/rpc/acceptance_snapshot", (route) =>
    route.fulfill({ status: 503, json: { message: "Synthetic unavailable" } }),
  );
  await page
    .getByRole("button", { name: "Reload acceptance", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("Synthetic unavailable");
  await expect(
    page.getByText("Reload acceptance to retry.", { exact: true }),
  ).toBeVisible();
});
