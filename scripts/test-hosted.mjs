// Optional integration check. Fixture credentials must live outside this repository.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { chromium } from "@playwright/test";
const cfg = JSON.parse(await readFile(process.argv[2], "utf8"));
if (
  !cfg.allowSyntheticWrites ||
  !cfg.url.endsWith(".supabase.co") ||
  !cfg.key.startsWith("sb_publishable_")
)
  throw new Error("An explicitly approved synthetic fixture is required.");
const clients = [];
const checks = [];
const run = randomUUID().slice(0, 8);
const date = "2026-12-26";
function client() {
  return createClient(cfg.url, cfg.key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }),
    },
  });
}
async function signed(label) {
  const c = client();
  const user = cfg.users.find((u) => u.label === label);
  const { error } = await c.auth.signInWithPassword({
    email: user.email,
    password: user.password,
  });
  assert.equal(error, null, `Synthetic ${label} sign-in failed`);
  clients.push(c);
  return c;
}
async function ok(request) {
  const result = await request;
  if (result.error) throw new Error(result.error.message);
  return result.data;
}
async function denied(request) {
  const result = await request;
  assert.ok(result.error, "Unauthorized request unexpectedly succeeded");
}
const company = { p_company: cfg.company_id };
const lines = [
  { account_id: cfg.cash_id, debit: "0.1", credit: "0" },
  { account_id: cfg.cash_id, debit: "0.2", credit: "0" },
  { account_id: cfg.capital_id, debit: "0", credit: "0.3" },
];
const draft = (reference, key = randomUUID()) => ({
  ...company,
  p_key: key,
  p_date: date,
  p_reference: reference,
  p_description: "Synthetic hosted validation only",
  p_lines: lines,
});
const report = {
  environment: "isolated synthetic caneflow-dev fixture",
  checks,
};
let browser;
try {
  const admin = await signed("administrator"),
    secondAdmin = await signed("administrator"),
    accountant = await signed("accountant"),
    sales = await signed("sales"),
    outsider = await signed("outsider");
  const name = await ok(
    admin.from("companies").select("name").eq("id", cfg.company_id).single(),
  );
  assert.ok(
    name.name.startsWith("CaneFlow QA "),
    "Refusing to mutate a non-QA company",
  );
  checks.push("Actual Supabase Auth password sign-in for all synthetic roles");
  await denied(client().rpc("accounting_snapshot", company));
  await denied(sales.rpc("accounting_snapshot", company));
  await denied(outsider.rpc("accounting_snapshot", company));
  assert.deepEqual(
    await ok(
      outsider.from("journals").select("id").eq("company_id", cfg.company_id),
    ),
    [],
  );
  checks.push("Anonymous, sales and other-tenant accounting access denied");
  await denied(sales.rpc("post_journal", draft("QA-SALES-" + run)));
  await denied(
    accountant.rpc("set_period_lock", {
      ...company,
      p_period: cfg.period_id,
      p_locked: false,
      p_reason: "Synthetic unauthorized reopen",
    }),
  );
  await denied(
    admin
      .from("memberships")
      .insert({
        company_id: cfg.other_company_id,
        user_id: cfg.users.find((u) => u.label === "administrator").id,
        role: "administrator",
      }),
  );
  checks.push(
    "Posting role, administrator-only reopening and membership write restrictions",
  );
  await ok(
    admin.rpc("set_period_lock", {
      ...company,
      p_period: cfg.period_id,
      p_locked: false,
      p_reason: "Start synthetic concurrency check",
    }),
  );
  const request = draft("QA-DUP-" + run);
  const ids = await Promise.all([
    ok(admin.rpc("post_journal", request)),
    ok(secondAdmin.rpc("post_journal", request)),
  ]);
  assert.equal(ids[0], ids[1]);
  await denied(
    admin.rpc("post_journal", {
      ...request,
      p_description: "Different request",
    }),
  );
  const saved = await ok(admin.rpc("accounting_snapshot", company));
  assert.equal(
    saved.journals.filter((j) => j.reference === request.p_reference).length,
    1,
  );
  assert.equal(
    typeof saved.journals.find((j) => j.id === ids[0]).lines[0].debit,
    "string",
  );
  checks.push(
    "Concurrent duplicate posting produces one exact, persistent journal",
  );
  const raceDraft = draft("QA-LOCK-" + run);
  const race = await Promise.all([
    admin.rpc("post_journal", raceDraft),
    secondAdmin.rpc("set_period_lock", {
      ...company,
      p_period: cfg.period_id,
      p_locked: true,
      p_reason: "Synthetic posting/lock race",
    }),
  ]);
  assert.equal(race[1].error, null);
  const afterLock = await ok(admin.rpc("accounting_snapshot", company));
  assert.equal(
    afterLock.periods.find((p) => p.id === cfg.period_id).locked,
    true,
  );
  assert.equal(
    afterLock.journals.filter((j) => j.reference === raceDraft.p_reference)
      .length,
    race[0].error ? 0 : 1,
  );
  await denied(admin.rpc("post_journal", draft("QA-LOCKED-" + run)));
  checks.push(
    "Concurrent posting/period-lock commands preserve valid ordering",
  );
  await ok(
    admin.rpc("set_period_lock", {
      ...company,
      p_period: cfg.period_id,
      p_locked: false,
      p_reason: "Reopen after synthetic race",
    }),
  );
  const reverse = (key) => ({
    ...company,
    p_journal: ids[0],
    p_key: key,
    p_date: date,
    p_reason: "Synthetic inverse reversal race",
  });
  const reversals = await Promise.all([
    admin.rpc("reverse_journal", reverse(randomUUID())),
    secondAdmin.rpc("reverse_journal", reverse(randomUUID())),
  ]);
  assert.equal(reversals.filter((r) => !r.error).length, 1);
  const afterReverse = await ok(admin.rpc("accounting_snapshot", company));
  assert.equal(
    afterReverse.journals.filter((j) => j.reversalOf === ids[0]).length,
    1,
  );
  for (const journal of afterReverse.journals) {
    const scaled = (v) => BigInt(v.replace(".", ""));
    assert.equal(
      journal.lines.reduce(
        (n, l) => n + scaled(l.debit) - scaled(l.credit),
        0n,
      ),
      0n,
    );
  }
  checks.push(
    "Concurrent reversals create one inverse entry and keep every journal balanced",
  );
  const base = process.argv[3] || "http://127.0.0.1:4173/";
  browser = await chromium.launch();
  async function signInPage(label) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();
    await page.goto(base + "#/workspace?view=accounting");
    await page.getByRole("button", { name: "Password", exact: true }).click();
    const user = cfg.users.find((u) => u.label === label);
    await page
      .getByRole("textbox", { name: "Email", exact: true })
      .fill(user.email);
    await page.getByLabel("Password", { exact: true }).fill(user.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    return { page, context };
  }
  const { page, context } = await signInPage("administrator");
  await page.getByText("Saved development ledger", { exact: true }).waitFor();
  await page.getByRole("button", { name: "New journal", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("textbox", { name: "Reference", exact: true })
    .fill("QA-UI-" + run);
  await dialog
    .getByRole("textbox", { name: "Description", exact: true })
    .fill("Synthetic browser persistence check");
  await dialog
    .getByRole("combobox", { name: "Account 1", exact: true })
    .selectOption(cfg.cash_id);
  await dialog
    .getByRole("combobox", { name: "Account 2", exact: true })
    .selectOption(cfg.capital_id);
  await dialog
    .getByRole("textbox", { name: "Debit 1", exact: true })
    .fill("0.0001");
  await dialog
    .getByRole("textbox", { name: "Credit 2", exact: true })
    .fill("0.0001");
  await dialog
    .getByRole("button", { name: "Post journal", exact: true })
    .click();
  await page
    .getByRole("status")
    .filter({ hasText: "Saved QA-UI-" + run })
    .waitFor();
  await page.reload();
  await page.getByText("Saved development ledger", { exact: true }).waitFor();
  await page.getByRole("tab", { name: "Journals", exact: true }).click();
  await page
    .getByRole("button", { name: "QA-UI-" + run, exact: true })
    .waitFor();
  await mkdir("docs/screenshots", { recursive: true });
  await page.screenshot({
    path: "docs/screenshots/connected-development-ledger.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page
    .getByRole("heading", { name: "Welcome back", exact: true })
    .waitFor();
  await context.close();
  checks.push(
    "Browser sign-in, exact posting, persistence after reload and sign-out",
  );
  const restricted = await signInPage("sales");
  await restricted.page
    .getByRole("heading", { name: "Accounting access restricted", exact: true })
    .waitFor();
  assert.equal(
    await restricted.page
      .getByRole("button", { name: "New journal", exact: true })
      .count(),
    0,
  );
  await restricted.context.close();
  checks.push(
    "Sales browser session sees role restriction instead of finance data",
  );
  report.result = "passed";
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  report.result = "failed";
  report.error = error.message;
  console.error(JSON.stringify(report, null, 2));
  process.exitCode = 1;
} finally {
  await browser?.close();
  for (const c of clients) await c.auth.signOut();
  await mkdir("docs", { recursive: true });
  await writeFile(
    "docs/hosted-validation.json",
    JSON.stringify(report, null, 2) + "\n",
  );
}
