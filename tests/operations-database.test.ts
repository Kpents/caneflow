import { storageStub } from "./storage-stub";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  describe,
  it,
  expect,
} from "vitest";
const id = (n: number) =>
  `11111111-0000-4000-8000-${String(n).padStart(12, "0")}`;
const c = id(1),
  other = id(2),
  admin = id(10),
  production = id(11),
  inventory = id(12),
  sales = id(13),
  supplier = id(20),
  raw = id(21),
  pack = id(22),
  finished = id(23),
  product = id(24),
  recipe = id(25),
  customer = id(26),
  invoice = id(27);
const accounts = {
  raw: id(100),
  packaging: id(101),
  finished: id(102),
  payable: id(103),
  cogs: id(104),
  waste: id(105),
  opening: id(106),
  ar: id(107),
  revenue: id(108),
  cash: id(109),
  bank: id(110),
  mobile_money: id(111),
  expense: id(112),
};
let db: PGlite;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(
    `create role anon;create role authenticated;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth,public to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;`,
  );
  await db.exec(storageStub);
  for (const f of readdirSync("supabase/migrations")
    .filter((x) => x.endsWith(".sql"))
    .sort())
    await db.exec(readFileSync("supabase/migrations/" + f, "utf8"));
  await db.exec(
    `insert into auth.users values('${admin}'),('${production}'),('${inventory}'),('${sales}');insert into public.companies(id,name) values('${c}','Synthetic pilot'),('${other}','Other synthetic company');insert into public.memberships values('${c}','${admin}','administrator'),('${c}','${production}','production'),('${c}','${inventory}','inventory'),('${c}','${sales}','sales');`,
  );
  for (const [k, v] of Object.entries(accounts)) {
    const kind =
      k === "payable"
        ? "Liability"
        : k === "opening"
          ? "Equity"
          : k === "revenue"
            ? "Revenue"
            : ["cogs", "waste", "expense"].includes(k)
              ? "Expense"
              : "Asset";
    await db.query(
      "insert into public.accounts(id,company_id,code,name,kind) values($1,$2,$3,$4,$5)",
      [v, c, String(1000 + Object.keys(accounts).indexOf(k)), k, kind],
    );
  }
  await db.exec(
    `insert into public.fiscal_periods(company_id,name,starts_on,ends_on) values('${c}','Synthetic December','2026-12-01','2026-12-31');`,
  );
}, 60000);
afterAll(async () => {
  await db?.close();
});
async function user(who = admin) {
  await db.exec("set local role authenticated");
  await db.query("select set_config('request.jwt.claim.sub',$1,true)", [who]);
}
async function cmd(
  action: Record<string, unknown>,
  key = randomUUID(),
  tenant = c,
) {
  const r = await db.query<{ id: string }>(
    "select public.operation_command($1,$2,$3::jsonb) id",
    [tenant, key, JSON.stringify(action)],
  );
  await db.exec("set constraints all immediate;set constraints all deferred;");
  return r.rows[0].id;
}
async function sale(action: Record<string, unknown>, key = randomUUID()) {
  const r = await db.query<{ id: string }>(
    "select public.sales_command($1,$2,$3::jsonb) id",
    [c, key, JSON.stringify(action)],
  );
  await db.exec("set constraints all immediate;set constraints all deferred;");
  return r.rows[0].id;
}
async function rejected(fn: () => Promise<unknown>, pattern: RegExp) {
  await db.exec("savepoint rejected");
  try {
    await expect(fn()).rejects.toThrow(pattern);
  } finally {
    await db.exec("rollback to rejected;release savepoint rejected;");
  }
}
beforeEach(async () => {
  await db.exec("begin");
  await user();
  await sale({
    action: "settings",
    id: c,
    receivable: accounts.ar,
    revenue: accounts.revenue,
    cash: accounts.cash,
    bank: accounts.bank,
    mobile_money: accounts.mobile_money,
  });
  await sale({
    action: "customer",
    id: customer,
    version: 0,
    name: "Synthetic buyer",
    active: true,
  });
  await sale({
    action: "product",
    id: product,
    version: 0,
    name: "Synthetic juice",
    sku: "SYN-250",
    size_ml: 250,
    price: "20",
    active: true,
  });
  await cmd({
    action: "settings",
    id: c,
    ...Object.fromEntries(
      Object.keys(accounts)
        .filter((k) =>
          [
            "raw",
            "packaging",
            "finished",
            "payable",
            "cogs",
            "waste",
            "opening",
          ].includes(k),
        )
        .map((k) => [k, accounts[k as keyof typeof accounts]]),
    ),
  });
  await cmd({
    action: "supplier",
    id: supplier,
    version: 0,
    name: "Synthetic supplier",
    active: true,
  });
  for (const item of [
    {
      id: raw,
      sku: "SYN-RAW",
      name: "Synthetic cane",
      kind: "raw",
      unit: "kg",
    },
    {
      id: pack,
      sku: "SYN-PACK",
      name: "Synthetic bottle",
      kind: "packaging",
      unit: "piece",
    },
    {
      id: finished,
      sku: "SYN-FIN",
      name: "Synthetic finished",
      kind: "finished",
      unit: "piece",
      product_id: product,
    },
  ])
    await cmd({
      action: "item",
      version: 0,
      minimum: "0",
      active: true,
      ...item,
    });
  await cmd({
    action: "recipe",
    id: recipe,
    version: 0,
    name: "Synthetic recipe",
    output_item: finished,
    inputs: [
      { item_id: raw, quantity: "0.25" },
      { item_id: pack, quantity: "1" },
    ],
    active: true,
  });
});
afterEach(async () => {
  await db.exec("rollback");
});
async function parseReturnBusiness(s: any) {
  const { parseSnapshot } = await import("../src/features/accounting/api"),
    { parseSales } = await import("../src/features/sales/model"),
    { parseOperations } = await import("../src/features/operations/model");
  return {
    ledger: parseSnapshot(s.ledger),
    sales: parseSales(s.sales),
    operations: parseOperations(s.operations),
  };
}
async function automationCommand(
  command: Record<string, unknown>,
  key = randomUUID(),
  tenant = c,
) {
  return (
    await db.query<{ id: string }>(
      "select public.automation_command($1,$2,$3::jsonb) id",
      [tenant, key, JSON.stringify(command)],
    )
  ).rows[0].id;
}
async function automationSnapshot(tenant = c) {
  return (
    await db.query<{ s: any }>("select public.automation_snapshot($1) s", [
      tenant,
    ])
  ).rows[0].s;
}
async function schedulerAvailable() {
  await db.exec(
    "reset role;create or replace function cane_private.draft_scheduler_available() returns boolean language sql stable set search_path='' as $$select true$$;",
  );
  await user();
}
async function tickDrafts() {
  await db.exec("reset role");
  const result = (
    await db.query<{ n: number }>("select cane_private.generate_due_drafts() n")
  ).rows[0].n;
  await user();
  return result;
}
async function autoSchedule(extra: Record<string, unknown> = {}) {
  const schedule = randomUUID();
  await flow({
    action: "schedule_save",
    id: schedule,
    version: 0,
    name: "Synthetic automatic recurring schedule",
    customer_id: customer,
    pricing: "retail",
    lines: [{ product_id: product, quantity: "1" }],
    starts_on: actualToday(),
    ends_on: null,
    interval_months: 1,
    terms_days: 7,
    active: true,
    ...extra,
  });
  return schedule;
}
const enableAutomation = (extra: Record<string, unknown> = {}) => ({
  enabled: true,
  version: 0,
  max_per_run: 3,
  reason: "Synthetic administrator reviewed automatic draft generation",
  confirmed: true,
  ...extra,
});
it("keeps recurring automation disabled by default, requires an available scheduler and records exact administrator settings replay", async () => {
  expect((await automationSnapshot()).settings).toBeNull();
  await rejected(
    () => automationCommand(enableAutomation()),
    /scheduling is unavailable/,
  );
  expect(await tickDrafts()).toBe(0);
  await schedulerAvailable();
  const command = enableAutomation(),
    key = randomUUID();
  await automationCommand(command, key);
  await automationCommand(command, key);
  expect((await automationSnapshot()).settings).toMatchObject({
    enabled: true,
    owner_id: admin,
    version: 1,
    max_per_run: 3,
  });
  await rejected(
    () => automationCommand({ ...command, max_per_run: 4 }, key),
    /retry key conflicts/,
  );
  await automationCommand(
    enableAutomation({
      enabled: false,
      version: 1,
      reason: "Synthetic explicit pause",
    }),
  );
  expect((await automationSnapshot()).settings.enabled).toBe(false);
  await rejected(
    () => automationCommand(enableAutomation()),
    /settings changed/,
  );
});
it("generates due drafts through canonical recurrence without stock, financial posting or duplicate occurrences", async () => {
  const schedule = await autoSchedule();
  await schedulerAvailable();
  await automationCommand(enableAutomation());
  expect(await tickDrafts()).toBe(1);
  expect(await tickDrafts()).toBe(0);
  const state = (
    await db.query<{ s: any }>("select public.sales_snapshot($1) s", [c])
  ).rows[0].s;
  expect(state.invoices).toHaveLength(1);
  expect(state.invoices[0]).toMatchObject({
    state: "draft",
    total: "20.0000",
    journal_id: null,
  });
  expect(state.occurrences).toHaveLength(1);
  expect((await snap()).ledger.journals).toHaveLength(0);
  expect((await snap()).operations.events).toHaveLength(0);
  expect((await automationSnapshot()).settings.generated).toBe(1);
  await rejected(
    () =>
      flow({
        action: "schedule_generate",
        id: schedule,
        version: 1,
        invoice_id: randomUUID(),
      }),
    /Schedule changed/,
  );
  expect(
    (await db.query<{ s: string }>("select auth.uid()::text s")).rows[0].s,
  ).toBe(admin);
});
it("bounds recurring catch-up to one occurrence per schedule per run and respects the configured draft limit", async () => {
  const date = new Date();
  const start = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1),
  )
    .toISOString()
    .slice(0, 10);
  const one = await autoSchedule({ starts_on: start }),
    two = await autoSchedule({ starts_on: start });
  await schedulerAvailable();
  await automationCommand(enableAutomation({ max_per_run: 1 }));
  expect(await tickDrafts()).toBe(1);
  expect(await tickDrafts()).toBe(1);
  const state = (
    await db.query<{ s: any }>("select public.sales_snapshot($1) s", [c])
  ).rows[0].s;
  expect(state.occurrences).toHaveLength(2);
  expect(new Set(state.occurrences.map((r: any) => r.schedule_id))).toEqual(
    new Set([one, two]),
  );
});
it("pauses automatic drafts when the approving administrator loses access, is banned or the company leaves development", async () => {
  await autoSchedule();
  await schedulerAvailable();
  await automationCommand(enableAutomation());
  await db.exec(
    `reset role;update public.memberships set role='accountant' where company_id='${c}' and user_id='${admin}';`,
  );
  expect(await tickDrafts()).toBe(0);
  await db.exec(
    `reset role;update public.memberships set role='administrator' where company_id='${c}' and user_id='${admin}';`,
  );
  await user();
  expect((await automationSnapshot()).settings.enabled).toBe(false);
  await automationCommand(enableAutomation({ version: 2 }));
  await db.exec(
    `reset role;alter table auth.users add column banned_until timestamptz;update auth.users set banned_until='2099-12-31' where id='${admin}';`,
  );
  expect(await tickDrafts()).toBe(0);
  expect((await automationSnapshot()).settings.enabled).toBe(false);
  await db.exec(
    `reset role;update auth.users set banned_until=null where id='${admin}';`,
  );
  await user();
  await automationCommand(enableAutomation({ version: 4 }));
  await db.exec(
    `reset role;update public.companies set environment='production' where id='${c}';`,
  );
  expect(await tickDrafts()).toBe(0);
  expect((await automationSnapshot()).settings.enabled).toBe(false);
  expect((await snap()).sales.invoices).toHaveLength(0);
});
it("rolls back a company's draft group and pauses when a due schedule fails validation", async () => {
  await sale({
    action: "product",
    id: product,
    version: 1,
    sku: "SYN-250",
    name: "Synthetic juice",
    size_ml: 250,
    price: "20",
    wholesale_price: "10",
    active: true,
  });
  await autoSchedule({ id: id(801) });
  await autoSchedule({ id: id(802), pricing: "wholesale" });
  await sale({
    action: "product",
    id: product,
    version: 2,
    sku: "SYN-250",
    name: "Synthetic juice",
    size_ml: 250,
    price: "20",
    wholesale_price: null,
    active: true,
  });
  await schedulerAvailable();
  await automationCommand(enableAutomation());
  expect(await tickDrafts()).toBe(0);
  const state = (
    await db.query<{ s: any }>("select public.sales_snapshot($1) s", [c])
  ).rows[0].s;
  expect(state.invoices).toHaveLength(0);
  expect(state.occurrences).toHaveLength(0);
  expect(state.schedules.every((s: any) => s.version === 1)).toBe(true);
  expect((await automationSnapshot()).settings).toMatchObject({
    enabled: false,
    generated: 0,
  });
});
it("denies client execution of the global worker and protects automation settings from roles, tenants and actor spoofing", async () => {
  await user(sales);
  await rejected(() => automationSnapshot(), /Administrator/);
  await rejected(() => automationCommand(enableAutomation()), /Administrator/);
  await user();
  await rejected(() => automationSnapshot(other), /Administrator/);
  await rejected(
    () => automationCommand({ ...enableAutomation(), owner_id: sales }),
    /Invalid automation/,
  );
  await rejected(
    () => db.query("select cane_private.generate_due_drafts()"),
    /permission denied/,
  );
  await rejected(
    () => db.query("select * from public.invoice_automation"),
    /permission denied/,
  );
  await db.exec("set local role anon");
  await rejected(() => automationSnapshot(), /permission denied/);
  await user();
});
it("restores recurring automation paused even when its exported policy was enabled", async () => {
  await autoSchedule();
  await schedulerAvailable();
  await automationCommand(enableAutomation());
  const exported = (
    await db.query<{ s: any }>("select public.company_export($1) s", [c])
  ).rows[0].s;
  exported.files = [];
  expect(exported.tables.invoice_automation[0].enabled).toBe(true);
  const { recoveryTarget } = await import("./recovery-fixture"),
    { restoreCompany } = await import("../scripts/recovery-core.mjs");
  const target = await recoveryTarget([admin, production, inventory, sales]);
  try {
    const restored = await restoreCompany(target, exported);
    expect(restored.counts.invoice_automation).toBe(1);
    const cfg = (
      await target.query<{
        enabled: boolean;
        version: number;
        last_status: string;
      }>("select enabled,version,last_status from public.invoice_automation")
    ).rows[0];
    expect(cfg.enabled).toBe(false);
    expect(cfg.version).toBe(2);
    expect(cfg.last_status).toMatch(/recovery/);
    expect(
      (
        await target.query<{ n: number }>(
          "select cane_private.generate_due_drafts() n",
        )
      ).rows[0].n,
    ).toBe(0);
  } finally {
    await target.close();
  }
}, 30000);
it("restores the scheduler caller identity and audits the exact automatically generated invoice IDs", async () => {
  await autoSchedule();
  await schedulerAvailable();
  await automationCommand(enableAutomation());
  await user(inventory);
  await db.exec("reset role");
  expect(
    (
      await db.query<{ n: number }>(
        "select cane_private.generate_due_drafts() n",
      )
    ).rows[0].n,
  ).toBe(1);
  expect(
    (await db.query<{ id: string }>("select auth.uid()::text id")).rows[0].id,
  ).toBe(inventory);
  const audit = (
    await db.query<{ detail: any }>(
      "select detail from public.audit_events where company_id=$1 and action='automation.scheduled'",
      [c],
    )
  ).rows[0].detail;
  const invoice = (
    await db.query<{ id: string }>(
      "select id from public.sales_invoices where company_id=$1",
      [c],
    )
  ).rows[0].id;
  expect(audit).toMatchObject({
    origin: "database_scheduler",
    drafts: 1,
    invoice_ids: [invoice],
    generation_failed: false,
  });
  await user();
});
it("permits an emergency pause when new automation approvals reach history capacity", async () => {
  await schedulerAvailable();
  await automationCommand(enableAutomation());
  await db.exec("reset role");
  await db.query(
    "insert into cane_private.automation_requests select $1,gen_random_uuid(),'{}'::jsonb,$1 from generate_series(1,3999)",
    [c],
  );
  await user();
  await rejected(
    () => automationCommand(enableAutomation({ version: 1, max_per_run: 2 })),
    /history capacity/,
  );
  await automationCommand(
    enableAutomation({
      enabled: false,
      version: 1,
      reason: "Synthetic emergency pause at capacity",
    }),
  );
  expect((await automationSnapshot()).settings.enabled).toBe(false);
});
async function countCommand(
  command: Record<string, unknown>,
  key = randomUUID(),
  tenant = c,
) {
  return (
    await db.query<{ id: string }>(
      "select public.count_command($1,$2,$3::jsonb) id",
      [tenant, key, JSON.stringify(command)],
    )
  ).rows[0].id;
}
async function countSnapshot(tenant = c) {
  return (
    await db.query<{ s: any }>("select public.count_snapshot($1) s", [tenant])
  ).rows[0].s;
}
async function countDraft(lines?: any[]) {
  await opening();
  await countCommand({
    action: "settings",
    id: c,
    variance_account: accounts.waste,
  });
  const data = await countSnapshot(),
    rawLot = data.lots.find((l: any) => l.item_id === raw),
    packLot = data.lots.find((l: any) => l.item_id === pack);
  await user(inventory);
  const rid = randomUUID();
  await countCommand({
    action: "save",
    id: rid,
    version: 0,
    date: "2026-12-24",
    reference: "SYN-COUNT-" + rid,
    notes: "Synthetic independently checked physical lot count",
    lines: lines ?? [
      { lot_id: rawLot.id, expected_remaining: "20", counted: "18" },
      { lot_id: packLot.id, expected_remaining: "100", counted: "102" },
    ],
  });
  return { rid, rawLot, packLot };
}
it("posts an independently approved specific-lot count with exact loss/gain and recoverable immutable history", async () => {
  const { rid, rawLot, packLot } = await countDraft();
  await countCommand({ action: "submit", id: rid, version: 1 });
  const limited = await countSnapshot();
  expect(limited.counts[0].lines[0]).not.toHaveProperty("expected_value");
  expect(limited.settings).toBeNull();
  expect(limited.accounts).toHaveLength(0);
  await rejected(
    () =>
      countCommand({
        action: "approve",
        id: rid,
        version: 2,
        gain_costs: [],
        reason: "Synthetic self approval",
        confirmed: true,
      }),
    /Finance reviewer/,
  );
  await user();
  const approval = {
      action: "approve",
      id: rid,
      version: 2,
      gain_costs: [{ lot_id: packLot.id, unit_cost: "0.5" }],
      reason: "Synthetic independent review of losses and found packaging",
      confirmed: true,
    },
    key = randomUUID();
  await countCommand(approval, key);
  await countCommand(approval, key);
  const snapshot = await snap(),
    count = (await countSnapshot()).counts[0];
  expect(count).toMatchObject({
    state: "posted",
    version: 3,
    reported_by: inventory,
    submitted_by: inventory,
    reviewed_by: admin,
  });
  expect(
    snapshot.operations.lots.find((l: any) => l.id === rawLot.id),
  ).toMatchObject({ remaining: "18.0000", remaining_value: "36.0000" });
  expect(
    snapshot.operations.lots.find((l: any) => l.event_id === count.event_id),
  ).toMatchObject({ remaining: "2.0000", remaining_value: "1.0000" });
  const { summarize } = await import("../src/features/operations/model"),
    { reportAt } = await import("../src/features/operations/reports");
  const b = await parseReturnBusiness(snapshot);
  expect(summarize(b).stockValue).toBe(870000n);
  expect(
    reportAt(b, "2026-12-01", "2026-12-24").snapshot.operations.lots.find(
      (l) => l.id === rawLot.id,
    )?.remaining,
  ).toBe("18.0000");
  await rejected(
    () => countCommand({ ...approval, reason: "Changed payload" }, key),
    /retry key conflicts/,
  );
  await rejected(
    () =>
      countCommand({
        action: "settings",
        id: c,
        variance_account: accounts.expense,
      }),
    /freeze/,
  );
  await rejected(
    () =>
      cmd({
        action: "reverse",
        id: randomUUID(),
        event_id: count.event_id,
        date: "2026-12-24",
        reference: "SYN-BYPASS-COUNT",
        reason: "Synthetic bypass",
      }),
    /linked.*count correction/,
  );
  const exported = (
    await db.query<{ s: any }>("select public.company_export($1) s", [c])
  ).rows[0].s;
  exported.files = [];
  const { recoveryTarget } = await import("./recovery-fixture"),
    { restoreCompany } = await import("../scripts/recovery-core.mjs");
  const target = await recoveryTarget([admin, production, inventory, sales]);
  try {
    const restored = await restoreCompany(target, exported);
    expect(restored.counts.stock_counts).toBe(1);
    expect(restored.inventoryReconciled).toBe(true);
  } finally {
    await target.close();
  }
  await db.exec("reset role");
  await rejected(
    () =>
      db.query(
        "update public.stock_counts set notes='Changed history' where id=$1",
        [rid],
      ),
    /immutable/,
  );
  await user();
  await countCommand({
    action: "reverse",
    id: rid,
    version: 3,
    date: "2026-12-25",
    reason: "Synthetic physical adjustment correction independently reviewed",
  });
  expect((await countSnapshot()).counts[0]).toMatchObject({
    state: "reversed",
    reviewed_by: admin,
    corrected_by: admin,
    review_note: "Synthetic independent review of losses and found packaging",
    correction_note:
      "Synthetic physical adjustment correction independently reviewed",
  });
  await user(inventory);
  expect((await countSnapshot()).counts[0]).toMatchObject({
    review_note: null,
    correction_note: null,
  });
  await user();
  expect(
    (await snap()).operations.lots.find((l: any) => l.id === rawLot.id)
      .remaining,
  ).toBe("20.0000");
}, 30000);
it("denies self-approval by a finance preparer and rejects stale quantity/cost snapshots before posting", async () => {
  const { rid, rawLot } = await countDraft();
  await user();
  await rejected(
    () => countCommand({ action: "submit", id: rid, version: 1 }),
    /reporting worker/,
  );
  await user(inventory);
  await countCommand({ action: "submit", id: rid, version: 1 });
  await user();
  await make();
  await rejected(
    () =>
      countCommand({
        action: "approve",
        id: rid,
        version: 2,
        gain_costs: [],
        reason: "Synthetic stale count",
        confirmed: true,
      }),
    /quantity or cost changed/,
  );
  expect((await countSnapshot()).counts[0].state).toBe("submitted");
  const own = randomUUID(),
    lot = (await countSnapshot()).lots.find((l: any) => l.id === rawLot.id);
  await countCommand({
    action: "save",
    id: own,
    version: 0,
    reference: "SYN-SELF-COUNT",
    date: "2026-12-24",
    notes: "Synthetic finance preparer count",
    lines: [
      {
        lot_id: lot.id,
        expected_remaining: lot.remaining,
        counted: lot.remaining,
      },
    ],
  });
  await countCommand({ action: "submit", id: own, version: 1 });
  await rejected(
    () =>
      countCommand({
        action: "approve",
        id: own,
        version: 2,
        gain_costs: [],
        reason: "Synthetic self review",
        confirmed: true,
      }),
    /different finance reviewer/,
  );
});
it("requires explicit found-stock costs, rejects forged and duplicate lots, and preserves period/role/tenant gates", async () => {
  const { rid, rawLot, packLot } = await countDraft();
  await countCommand({ action: "submit", id: rid, version: 1 });
  await user();
  const command = {
    action: "approve",
    id: rid,
    version: 2,
    reason: "Synthetic count review",
    confirmed: true,
    gain_costs: [],
  };
  await rejected(() => countCommand(command), /positive unit cost/);
  await rejected(
    () =>
      countCommand({
        ...command,
        gain_costs: [{ lot_id: rawLot.id, unit_cost: "2" }],
      }),
    /positive counted differences/,
  );
  expect((await countSnapshot()).counts[0].state).toBe("submitted");
  expect(
    (await snap()).operations.lots.find((l: any) => l.id === rawLot.id)
      .remaining,
  ).toBe("20.0000");
  await db.exec(
    `reset role;update public.fiscal_periods set locked=true where company_id='${c}';`,
  );
  await user();
  await rejected(
    () =>
      countCommand({
        ...command,
        gain_costs: [{ lot_id: packLot.id, unit_cost: "0.5" }],
      }),
    /open fiscal period/,
  );
  await user(sales);
  await rejected(() => countSnapshot(), /count access/);
  await rejected(() => countCommand(command), /count access/);
  await user();
  await rejected(() => countSnapshot(other), /count access/);
  await db.exec("set local role anon");
  await rejected(() => countSnapshot(), /permission denied/);
  await user();
  await rejected(
    () => db.query("select * from public.stock_counts"),
    /permission denied/,
  );
});
it("records independently confirmed no-variance counts without fabricating a financial journal", async () => {
  const { rid } = await countDraft();
  await countCommand({
    action: "cancel",
    id: rid,
    version: 1,
    reason: "Synthetic replaced physical count",
  });
  const state = await countSnapshot(),
    lot = state.lots[0],
    noChange = randomUUID();
  await countCommand({
    action: "save",
    id: noChange,
    version: 0,
    date: "2026-12-24",
    reference: "SYN-NO-VARIANCE",
    notes: "Synthetic no variance physical count",
    lines: [
      {
        lot_id: lot.id,
        expected_remaining: lot.remaining,
        counted: lot.remaining,
      },
    ],
  });
  await countCommand({ action: "submit", id: noChange, version: 1 });
  await user();
  const before = (await snap()).ledger.journals.length;
  await countCommand({
    action: "approve",
    id: noChange,
    version: 2,
    gain_costs: [],
    confirmed: true,
    reason: "Synthetic independently verified matching stock",
  });
  expect((await snap()).ledger.journals).toHaveLength(before);
  expect(
    (await countSnapshot()).counts.find((r: any) => r.id === noChange),
  ).toMatchObject({ state: "posted", event_id: null });
});
it("protects found stock from reversal after downstream use and preserves dated controls after correction", async () => {
  await opening();
  await countCommand({
    action: "settings",
    id: c,
    variance_account: accounts.waste,
  });
  await cmd({
    action: "waste",
    id: randomUUID(),
    date: "2026-12-24",
    reference: "SYN-EMPTY-RAW",
    item_id: raw,
    quantity: "20",
    notes: "Synthetic approved raw disposal",
  });
  const lot = (await countSnapshot()).lots.find((l: any) => l.item_id === raw);
  await user(inventory);
  const rid = randomUUID();
  await countCommand({
    action: "save",
    id: rid,
    version: 0,
    date: "2026-12-25",
    reference: "SYN-FOUND-RAW",
    notes: "Synthetic found raw stock",
    lines: [{ lot_id: lot.id, expected_remaining: "0", counted: "2" }],
  });
  await countCommand({ action: "submit", id: rid, version: 1 });
  await user();
  await countCommand({
    action: "approve",
    id: rid,
    version: 2,
    gain_costs: [{ lot_id: lot.id, unit_cost: "2" }],
    confirmed: true,
    reason: "Synthetic independently reviewed found stock",
  });
  const disposal = randomUUID();
  await cmd({
    action: "waste",
    id: disposal,
    date: "2026-12-25",
    reference: "SYN-USED-FOUND",
    item_id: raw,
    quantity: "1",
    notes: "Synthetic later disposal",
  });
  await rejected(
    () =>
      countCommand({
        action: "reverse",
        id: rid,
        version: 3,
        date: "2026-12-25",
        reason: "Synthetic premature correction",
      }),
    /Found stock has been used/,
  );
  await cmd({
    action: "reverse",
    id: randomUUID(),
    event_id: disposal,
    date: "2026-12-25",
    reference: "SYN-UNDO-USE",
    reason: "Synthetic downstream correction",
  });
  await countCommand({
    action: "reverse",
    id: rid,
    version: 3,
    date: "2026-12-26",
    reason: "Synthetic reviewed count correction",
  });
  const run = await newAcceptance();
  await acceptance(observed(run, "reports"));
  expect((await acceptanceSnapshot(run)).results[0].evidence).toMatchObject({
    valid: true,
    stock_difference: "0.0000",
  });
});
it("rejects forged count actors, duplicate/foreign lots, fractional pieces and stale draft quantities", async () => {
  const { rawLot, packLot } = await countDraft();
  const base = {
    action: "save",
    id: randomUUID(),
    version: 0,
    reference: "SYN-BAD-COUNT",
    date: "2026-12-24",
    notes: "Synthetic validation of count inputs",
    lines: [{ lot_id: rawLot.id, expected_remaining: "20", counted: "19" }],
  };
  await rejected(
    () => countCommand({ ...base, reported_by: admin }),
    /Unexpected/,
  );
  await rejected(
    () =>
      countCommand({
        ...base,
        lines: [
          { lot_id: randomUUID(), expected_remaining: "0", counted: "1" },
        ],
      }),
    /Company stock lot/,
  );
  await rejected(
    () => countCommand({ ...base, lines: [base.lines[0], base.lines[0]] }),
    /each company lot once/,
  );
  await rejected(
    () =>
      countCommand({
        ...base,
        lines: [
          { lot_id: packLot.id, expected_remaining: "100", counted: "99.5" },
        ],
      }),
    /whole numbers/,
  );
  await rejected(
    () =>
      countCommand({
        ...base,
        lines: [{ lot_id: rawLot.id, expected_remaining: "21", counted: "19" }],
      }),
    /quantity changed/,
  );
  await rejected(
    () =>
      countCommand({ ...base, lines: [{ ...base.lines[0], unit_cost: "1" }] }),
    /expected quantity and physical count only/,
  );
});
it("rejects stale value-only changes and refuses artificial journals for zero-valued count differences", async () => {
  await opening();
  const batch = await make();
  await countCommand({
    action: "settings",
    id: c,
    variance_account: accounts.waste,
  });
  const lot = (await countSnapshot()).lots.find(
    (l: any) => l.event_id === batch,
  );
  await user(inventory);
  const rid = randomUUID();
  await countCommand({
    action: "save",
    id: rid,
    version: 0,
    date: "2026-12-24",
    reference: "SYN-COST-STALE",
    notes: "Synthetic value-only change verification",
    lines: [{ lot_id: lot.id, expected_remaining: "4", counted: "3" }],
  });
  await countCommand({ action: "submit", id: rid, version: 1 });
  await user();
  const expense = randomUUID();
  await cmd({
    action: "expense",
    id: expense,
    date: "2026-12-24",
    reference: "SYN-COUNT-OVERHEAD",
    supplier_id: supplier,
    due_date: "2026-12-31",
    expense_account: accounts.expense,
    amount: "4",
    notes: "Synthetic reviewed overhead",
  });
  await cmd({
    action: "cost_allocation",
    id: randomUUID(),
    date: "2026-12-24",
    reference: "SYN-COUNT-ALLOCATION",
    expense_id: expense,
    batch_id: batch,
    category: "overhead",
    amount: "4",
  });
  await rejected(
    () =>
      countCommand({
        action: "approve",
        id: rid,
        version: 2,
        gain_costs: [],
        confirmed: true,
        reason: "Synthetic stale cost approval",
      }),
    /quantity or cost changed/,
  );
  await db.exec("reset role");
  const freeLot = randomUUID();
  await db.query(
    "insert into public.stock_lots(id,company_id,item_id,event_id,code,received_on,quantity,remaining,value,remaining_value) values($1,$2,$3,$4,'SYN-ZERO-VALUE','2026-12-24',1,1,0,0)",
    [freeLot, c, finished, batch],
  );
  await user(inventory);
  const zero = randomUUID();
  await countCommand({
    action: "save",
    id: zero,
    version: 0,
    date: "2026-12-24",
    reference: "SYN-ZERO-VALUE-COUNT",
    notes: "Synthetic zero-valued lot difference",
    lines: [{ lot_id: freeLot, expected_remaining: "1", counted: "0" }],
  });
  await countCommand({ action: "submit", id: zero, version: 1 });
  await user();
  const before = (await snap()).ledger.journals.length;
  await rejected(
    () =>
      countCommand({
        action: "approve",
        id: zero,
        version: 2,
        gain_costs: [],
        confirmed: true,
        reason: "Synthetic zero value difference review",
      }),
    /Zero-valued stock differences/,
  );
  expect((await snap()).ledger.journals).toHaveLength(before);
});
async function returned(
  command: Record<string, unknown>,
  key = randomUUID(),
  tenant = c,
) {
  return (
    await db.query<{ id: string }>(
      "select public.return_command($1,$2,$3::jsonb) id",
      [tenant, key, JSON.stringify(command)],
    )
  ).rows[0].id;
}
async function returnFixture(paid = "0", expiry = "2099-12-31") {
  await opening();
  await make({ expiry });
  await draft();
  await post();
  const receipt = randomUUID();
  if (paid !== "0")
    await sale({
      action: "receipt",
      id: receipt,
      invoice_id: invoice,
      date: "2026-12-24",
      amount: paid,
      method: "bank",
      reference: "SYN-RETURN-RECEIPT",
    });
  return { receipt };
}
function returnPayload(extra: Record<string, unknown> = {}) {
  return {
    action: "return",
    id: randomUUID(),
    invoice_id: invoice,
    date: "2026-12-24",
    reference: "SYN-RETURN-" + randomUUID(),
    reason: "Synthetic inspected customer return",
    disposition: "restock",
    lines: [{ source_index: 1, product_id: product, quantity: "1" }],
    expected_due: "60",
    expected_refund: "0",
    confirmed: true,
    ...extra,
  };
}
it("returns unpaid bottles at original price/cost once, retaining immutable trace and coherent dated reports", async () => {
  await returnFixture();
  const request = returnPayload({ date: "2026-12-25" }),
    key = randomUUID();
  await returned(request, key);
  await returned(request, key);
  let s = await snap();
  const r = s.sales.returns[0];
  expect(s.sales.returns).toHaveLength(1);
  expect(r).toMatchObject({
    amount: "20.0000",
    cost: "1.0000",
    refund: "0.0000",
    disposition: "restock",
  });
  expect(r.lines[0].allocations[0]).toMatchObject({
    quantity: "1",
    cost: "1.0000",
  });
  expect(
    s.operations.lots.filter((l: any) => l.event_id === r.event_id)[0],
  ).toMatchObject({
    remaining: "1.0000",
    remaining_value: "1.0000",
    expires_on: "2099-12-31",
  });
  expect(s.sales.invoices[0]).toMatchObject({
    paid: "0.0000",
    credited: "20.0000",
  });
  const { summarize } = await import("../src/features/operations/model"),
    { reportAt } = await import("../src/features/operations/reports"),
    { parseSnapshot } = await import("../src/features/accounting/api");
  const b = await parseReturnBusiness(s);
  expect(
    reportAt(b, "2026-12-01", "2026-12-24").snapshot.operations.lots.some(
      (l) => l.event_id === r.event_id,
    ),
  ).toBe(false);
  const report = reportAt(b, "2026-12-01", "2026-12-25");
  expect(report.profitByProduct[0]).toMatchObject({
    quantity: 2n,
    revenue: 400000n,
    cost: 20000n,
  });
  expect(summarize(report.snapshot).ar).toBe(400000n);
  await rejected(
    () => returned({ ...request, reason: "Different payload" }, key),
    /retry key conflicts/,
  );
  await rejected(
    () =>
      flow({
        action: "reverse_credit",
        id: r.credit_id,
        date: "2026-12-25",
        reason: "Synthetic bypass attempt",
      }),
    /sales return correction/,
  );
  await rejected(
    () =>
      cmd({
        action: "reverse",
        id: randomUUID(),
        event_id: r.event_id,
        date: "2026-12-25",
        reference: "SYN-RETURN-BYPASS",
        reason: "Synthetic bypass attempt",
      }),
    /linked return or stock count correction/,
  );
  await db.exec("reset role");
  await rejected(
    () =>
      db.query("update public.sales_returns set amount=1 where company_id=$1", [
        c,
      ]),
    /immutable/,
  );
  await user();
});
it("splits a partially paid return into unpaid credit and exact refund, blocks receipt reversal and reverses linked facts together", async () => {
  const { receipt } = await returnFixture("50");
  const request = returnPayload({
    expected_due: "10",
    expected_refund: "10",
    method: "bank",
  });
  await returned(request);
  const s = await snap(),
    r = s.sales.returns[0];
  expect(r.refund).toBe("10.0000");
  expect(s.sales.invoices[0]).toMatchObject({
    paid: "40.0000",
    credited: "20.0000",
  });
  await rejected(
    () =>
      sale({
        action: "receipt",
        id: randomUUID(),
        invoice_id: invoice,
        date: "2026-12-24",
        amount: "0.0001",
        method: "bank",
        reference: "SYN-OVER",
      }),
    /exceeds/,
  );
  await rejected(
    () =>
      sale({
        action: "reverse_receipt",
        id: receipt,
        date: "2026-12-24",
        reason: "Synthetic refunded receipt correction",
      }),
    /refunded sales returns/,
  );
  await rejected(
    () =>
      db.query("select public.reverse_journal($1,$2,$3,$4,$5)", [
        c,
        r.refund_journal_id,
        randomUUID(),
        "2026-12-24",
        "Synthetic direct reversal",
      ]),
    /sales return correction/,
  );
  await returned({
    action: "reverse_return",
    id: r.id,
    date: "2026-12-26",
    reason: "Synthetic return and actual refund correction reviewed",
  });
  const after = await snap();
  expect(after.sales.invoices[0]).toMatchObject({
    paid: "50.0000",
    credited: "0",
  });
  expect(after.sales.returns[0].reversal_id).toBeTruthy();
  const { summarize } = await import("../src/features/operations/model"),
    { reportAt } = await import("../src/features/operations/reports");
  const b = await parseReturnBusiness(after);
  expect(
    reportAt(b, "2026-12-24", "2026-12-25").snapshot.sales.invoices[0].paid,
  ).toBe("40.0000");
  expect(
    reportAt(b, "2026-12-24", "2026-12-26").snapshot.sales.invoices[0].paid,
  ).toBe("50.0000");
  expect(
    reportAt(b, "2026-12-26", "2026-12-26").profitByProduct[0],
  ).toMatchObject({ quantity: 1n, revenue: 200000n, cost: 10000n });
});
it("discards expired customer goods without inventing usable stock or recovering cost", async () => {
  await returnFixture("60", "2026-12-24");
  const cmd = returnPayload({
    date: "2026-12-25",
    expected_due: "0",
    expected_refund: "20",
    method: "cash",
  });
  await rejected(() => returned(cmd), /Expired goods/);
  await returned({ ...cmd, disposition: "discard" });
  const s = await snap(),
    r = s.sales.returns[0];
  expect(r).toMatchObject({ cost: "0.0000", refund: "20.0000" });
  expect(
    s.operations.lots.filter((l: any) => l.event_id === r.event_id),
  ).toHaveLength(0);
  const { summarize } = await import("../src/features/operations/model"),
    { reportAt } = await import("../src/features/operations/reports");
  expect(
    reportAt(await parseReturnBusiness(s), "2026-12-01", "2026-12-25")
      .profitByProduct[0],
  ).toMatchObject({ quantity: 2n, revenue: 400000n, cost: 30000n });
});
it("rejects overreturns, stale settlement, foreign products, posting locks and active allowance overlap atomically", async () => {
  await returnFixture("20");
  await rejected(
    () => returned(returnPayload({ expected_due: "60" })),
    /balance or refund changed/,
  );
  await rejected(
    () =>
      returned(
        returnPayload({
          lines: [{ source_index: 1, product_id: product, quantity: "4" }],
        }),
      ),
    /remaining sold quantity/,
  );
  await rejected(
    () =>
      returned(
        returnPayload({
          lines: [{ source_index: 1, product_id: randomUUID(), quantity: "1" }],
        }),
      ),
    /not on this invoice/,
  );
  await rejected(
    () =>
      returned(
        returnPayload({
          lines: [
            { source_index: 1, product_id: product, quantity: "1" },
            { source_index: 1, product_id: product, quantity: "1" },
          ],
        }),
      ),
    /each product once/,
  );
  await flow({
    action: "credit",
    id: randomUUID(),
    invoice_id: invoice,
    date: "2026-12-24",
    reference: "SYN-ALLOWANCE",
    reason: "Synthetic allowance",
    amount: "40",
    expected_due: "40",
  });
  await rejected(
    () =>
      returned(
        returnPayload({
          lines: [{ source_index: 1, product_id: product, quantity: "2" }],
          expected_due: "0",
          expected_refund: "40",
          method: "bank",
        }),
      ),
    /overlaps existing credits/,
  );
  expect((await snap()).sales.returns).toHaveLength(0);
  await db.exec(
    `reset role;update public.fiscal_periods set locked=true where company_id='${c}';`,
  );
  await user();
  await rejected(
    () =>
      returned(
        returnPayload({
          expected_due: "0",
          expected_refund: "20",
          method: "bank",
        }),
      ),
    /open fiscal period/,
  );
  await db.exec(
    `reset role;update public.companies set environment='production' where id='${c}';`,
  );
  await user();
  await rejected(() => returned(returnPayload()), /development-only/);
});
it("preserves fractional sold-cost conservation across partial returns and requires downstream and latest-first corrections", async () => {
  await opening();
  await make({
    output_quantity: "3",
    inputs: [
      { item_id: raw, quantity: "0.0001" },
      { item_id: pack, quantity: "3" },
    ],
    expiry: "2099-12-31",
  });
  await draft();
  await post();
  const one = returnPayload();
  await returned(one);
  const two = returnPayload({ expected_due: "40" });
  await returned(two);
  const three = returnPayload({ expected_due: "20" });
  await returned(three);
  let s = await snap();
  expect(
    s.sales.returns.reduce((n: number, r: any) => n + Number(r.cost), 0),
  ).toBeCloseTo(1.5002, 4);
  await rejected(
    () =>
      returned({
        action: "reverse_return",
        id: one.id,
        date: "2026-12-24",
        reason: "Synthetic out of order correction",
      }),
    /later returns/,
  );
  const secondInvoice = randomUUID();
  await sale({
    action: "draft",
    id: secondInvoice,
    version: 0,
    customer_id: customer,
    date: "2026-12-25",
    due_date: "2026-12-31",
    lines: [{ source_index: 1, product_id: product, quantity: "3" }],
  });
  await sale({ action: "post", id: secondInvoice, version: 1 });
  await rejected(
    () =>
      returned({
        action: "reverse_return",
        id: three.id,
        date: "2026-12-25",
        reason: "Synthetic used stock correction",
      }),
    /stock has been used/,
  );
  await sale({
    action: "cancel",
    id: secondInvoice,
    date: "2026-12-25",
    reason: "Synthetic downstream cancellation",
  });
  for (const r of [three, two, one])
    await returned({
      action: "reverse_return",
      id: r.id,
      date: "2026-12-25",
      reason: "Synthetic reviewed return correction",
    });
  expect((await snap()).sales.returns.every((r: any) => r.reversal_id)).toBe(
    true,
  );
});
it("redacts original costs for sales, denies nonfinance/tenant/anonymous writes and restores return/refund evidence", async () => {
  await returnFixture("60");
  const request = returnPayload({
    expected_due: "0",
    expected_refund: "20",
    method: "bank",
  });
  await returned(request);
  await user(sales);
  const salesState = (
    await db.query<{ s: any }>("select public.sales_snapshot($1) s", [c])
  ).rows[0].s;
  expect(salesState.returns[0].cost).toBeNull();
  expect(salesState.returns[0].lines[0]).not.toHaveProperty("allocations");
  await rejected(() => returned(request), /Finance access/);
  await user(production);
  await rejected(() => returned(request), /Finance access/);
  await user();
  await rejected(
    () => returned(request, randomUUID(), other),
    /Finance access/,
  );
  await db.exec("set local role anon");
  await rejected(() => returned(request), /permission denied/);
  await user();
  await rejected(
    () => db.query("select * from public.sales_returns"),
    /permission denied/,
  );
  const exported = (
    await db.query<{ s: any }>("select public.company_export($1) s", [c])
  ).rows[0].s;
  exported.files = [];
  const { recoveryTarget } = await import("./recovery-fixture"),
    { restoreCompany } = await import("../scripts/recovery-core.mjs");
  const target = await recoveryTarget([admin, production, inventory, sales]);
  try {
    const restored = await restoreCompany(target, exported);
    expect(restored.counts.sales_returns).toBe(1);
    expect(restored.counts.return_requests).toBe(1);
    expect(restored.inventoryReconciled).toBe(true);
  } finally {
    await target.close();
  }
}, 30000);
it("requires the inspected original sale batch and never substitutes a different expiry or cost source", async () => {
  await opening();
  await make({
    output_quantity: "1",
    lot: "SYN-FIRST-BATCH",
    expiry: "2026-12-24",
    inputs: [
      { item_id: raw, quantity: "0.25" },
      { item_id: pack, quantity: "1" },
    ],
  });
  await make({
    output_quantity: "3",
    lot: "SYN-SECOND-BATCH",
    expiry: "2099-12-31",
    inputs: [
      { item_id: raw, quantity: "0.75" },
      { item_id: pack, quantity: "3" },
    ],
  });
  await draft();
  await post();
  let s = await snap();
  expect(s.sales.return_sources).toHaveLength(2);
  await rejected(
    () =>
      returned(
        returnPayload({
          date: "2026-12-25",
          lines: [{ product_id: product, quantity: "2", source_index: 1 }],
        }),
      ),
    /Expired goods|selected original/,
  );
  await rejected(
    () =>
      returned(
        returnPayload({
          date: "2026-12-25",
          lines: [{ product_id: product, quantity: "1", source_index: 999 }],
        }),
      ),
    /selected original/,
  );
  await returned(
    returnPayload({
      date: "2026-12-25",
      lines: [{ product_id: product, quantity: "2", source_index: 2 }],
    }),
  );
  s = await snap();
  const r = s.sales.returns[0];
  expect(r.cost).toBe("2.0000");
  expect(
    s.operations.lots.find((l: any) => l.event_id === r.event_id).expires_on,
  ).toBe("2099-12-31");
  expect(
    s.sales.return_sources.find((x: any) => x.source_index === 2).remaining,
  ).toBe("0.0000");
  const run = await newAcceptance();
  await acceptance(observed(run, "reports"));
  expect((await acceptanceSnapshot(run)).results[0].evidence).toMatchObject({
    valid: true,
    receivables_difference: "0.0000",
    stock_difference: "0.0000",
  });
});
const opening = (key = randomUUID()) =>
  cmd(
    {
      action: "opening",
      id: randomUUID(),
      date: "2026-12-24",
      reference: "Synthetic opening " + key,
      lines: [
        {
          item_id: raw,
          quantity: "20",
          unit_cost: "2",
          lot: "SYN-RAW-LOT",
          expiry: "2026-12-31",
        },
        {
          item_id: pack,
          quantity: "100",
          unit_cost: "0.5",
          lot: "SYN-PACK-LOT",
          expiry: "",
        },
      ],
    },
    key,
  );
const make = (overrides: Record<string, unknown> = {}) =>
  cmd({
    action: "production",
    id: randomUUID(),
    date: "2026-12-24",
    reference: "Synthetic batch " + randomUUID(),
    recipe_id: recipe,
    recipe_version: 1,
    output_quantity: "4",
    lot: "SYN-FIN-LOT",
    expiry: "2026-12-31",
    inputs: [
      { item_id: raw, quantity: "1" },
      { item_id: pack, quantity: "4" },
    ],
    notes: "Synthetic actual production",
    ...overrides,
  });
const draft = () =>
  sale({
    action: "draft",
    id: invoice,
    version: 0,
    customer_id: customer,
    date: "2026-12-24",
    due_date: "2026-12-31",
    lines: [{ product_id: product, quantity: "3" }],
  });
const post = () => sale({ action: "post", id: invoice, version: 1 });
const snap = async () =>
  (await db.query<{ v: any }>("select public.business_snapshot($1) v", [c]))
    .rows[0].v;
describe("Connected pilot operational integrity", () => {
  it("conserves material cost from opening stock through production and sale", async () => {
    await opening();
    await make();
    await draft();
    await post();
    const s = await snap();
    expect(
      s.operations.lots.find((l: any) => l.code === "SYN-FIN-LOT").remaining,
    ).toBe("1.0000");
    expect(
      s.operations.lots.find((l: any) => l.code === "SYN-FIN-LOT")
        .remaining_value,
    ).toBe("1.0000");
    const j = await db.query<{ balance: string }>(
      "select balance from public.trial_balance where account_id=$1",
      [accounts.cogs],
    );
    expect(j.rows[0].balance).toBe("3.0000");
    expect(s.sales.invoices[0].total).toBe("60.0000");
    expect(s.sales.inventory_enabled).toBe(true);
  });
  it("rolls back the whole invoice when stock is insufficient", async () => {
    await draft();
    const before = (await snap()).ledger.journals.length;
    await rejected(post, /Insufficient/);
    const s = await snap();
    expect(s.sales.invoices[0].state).toBe("draft");
    expect(s.sales.invoices[0].number).toBeNull();
    expect(s.ledger.journals).toHaveLength(before);
  });
  it("replays production exactly and rejects a changed payload", async () => {
    await opening();
    const key = randomUUID(),
      payload = {
        action: "production",
        id: randomUUID(),
        date: "2026-12-24",
        reference: "Replay",
        recipe_id: recipe,
        recipe_version: 1,
        output_quantity: "4",
        lot: "REPLAY",
        expiry: "2026-12-31",
        inputs: [
          { item_id: raw, quantity: "1" },
          { item_id: pack, quantity: "4" },
        ],
        notes: "Synthetic",
      };
    expect(await cmd(payload, key)).toBe(await cmd(payload, key));
    expect(
      (await snap()).operations.events.filter(
        (e: any) => e.kind === "production",
      ),
    ).toHaveLength(1);
    await rejected(
      () => cmd({ ...payload, output_quantity: "5" }, key),
      /Idempotency/,
    );
  });
  it("restores exact stock and cost on cancellation then reverses production", async () => {
    await opening();
    const batch = await make();
    await draft();
    await post();
    await sale({
      action: "cancel",
      id: invoice,
      date: "2026-12-24",
      reason: "Synthetic correction",
    });
    expect(
      (await snap()).operations.lots.find((l: any) => l.code === "SYN-FIN-LOT")
        .remaining_value,
    ).toBe("4.0000");
    await cmd({
      action: "reverse",
      id: randomUUID(),
      event_id: batch,
      date: "2026-12-24",
      reference: "Correction",
      reason: "Synthetic correction",
    });
    const s = await snap();
    expect(
      s.operations.lots.find((l: any) => l.code === "SYN-RAW-LOT").remaining,
    ).toBe("20.0000");
    expect(
      s.operations.lots.find((l: any) => l.code === "SYN-FIN-LOT").remaining,
    ).toBe("0.0000");
  }, 30000);
  it("prevents reversing used output or generic linked journals", async () => {
    await opening();
    const batch = await make();
    await draft();
    await post();
    await rejected(
      () =>
        cmd({
          action: "reverse",
          id: randomUUID(),
          event_id: batch,
          date: "2026-12-24",
          reference: "Bad reverse",
          reason: "Synthetic correction",
        }),
      /used/,
    );
    const s = await snap(),
      e = s.operations.events.find((e: any) => e.kind === "production");
    await rejected(
      () =>
        db.query("select public.reverse_journal($1,$2,$3,$4,$5)", [
          c,
          e.journal_id,
          randomUUID(),
          "2026-12-24",
          "Wrong route",
        ]),
      /operations workspace/,
    );
  });
  it("records payable bills, partial payments and inverse corrections", async () => {
    const bill = await cmd({
      action: "purchase",
      id: randomUUID(),
      date: "2026-12-24",
      due_date: "2026-12-31",
      supplier_id: supplier,
      reference: "Synthetic bill",
      lines: [
        {
          item_id: raw,
          quantity: "10",
          unit_cost: "3",
          lot: "PURCHASED",
          expiry: "2026-12-31",
        },
      ],
    });
    const payment = await cmd({
      action: "payment",
      id: randomUUID(),
      date: "2026-12-24",
      reference: "Synthetic payment",
      document_id: bill,
      amount: "10",
      method: "bank",
    });
    expect(
      (await snap()).operations.events.find((e: any) => e.id === bill).paid,
    ).toBe("10.0000");
    await rejected(
      () =>
        cmd({
          action: "payment",
          id: randomUUID(),
          date: "2026-12-24",
          reference: "Overpay",
          document_id: bill,
          amount: "21",
          method: "cash",
        }),
      /exceeds/,
    );
    await rejected(
      () =>
        cmd({
          action: "reverse",
          id: randomUUID(),
          event_id: bill,
          date: "2026-12-24",
          reference: "Wrong",
          reason: "Synthetic correction",
        }),
      /Reverse payments/,
    );
    for (const event_id of [payment, bill])
      await cmd({
        action: "reverse",
        id: randomUUID(),
        event_id,
        date: "2026-12-24",
        reference: "Correction",
        reason: "Synthetic correction",
      });
    expect(
      (
        await db.query<{ balance: string }>(
          "select balance from public.trial_balance",
        )
      ).rows.every((r) => Number(r.balance) === 0),
    ).toBe(true);
  });
  it("posts expense bills and locks periods for operational commands", async () => {
    await cmd({
      action: "expense",
      id: randomUUID(),
      date: "2026-12-24",
      due_date: "2026-12-31",
      supplier_id: supplier,
      reference: "Synthetic expense",
      amount: "0.1001",
      expense_account: accounts.expense,
    });
    expect((await snap()).operations.events[0].amount).toBe("0.1001");
    await db.query(
      "select public.set_period_lock($1,id,true,'Synthetic lock') from public.fiscal_periods where company_id=$1",
      [c],
    );
    await rejected(opening, /open fiscal period/);
  });
  it("excludes expired stock, allows spoilage and preserves cost on reversal", async () => {
    await cmd({
      action: "opening",
      id: randomUUID(),
      date: "2026-12-24",
      reference: "Expired opening",
      lines: [
        {
          item_id: raw,
          quantity: "20",
          unit_cost: "2",
          lot: "EXPIRED",
          expiry: "2026-12-24",
        },
        {
          item_id: pack,
          quantity: "100",
          unit_cost: "0.5",
          lot: "PACK",
          expiry: "",
        },
      ],
    });
    await rejected(() => make({ date: "2026-12-25" }), /Insufficient/);
    const waste = await cmd({
      action: "waste",
      id: randomUUID(),
      date: "2026-12-25",
      reference: "Synthetic spoilage",
      item_id: raw,
      quantity: "2",
      notes: "Expired actual stock",
    });
    expect(
      (await snap()).operations.lots.find((l: any) => l.code === "EXPIRED")
        .remaining_value,
    ).toBe("36.0000");
    await cmd({
      action: "reverse",
      id: randomUUID(),
      event_id: waste,
      date: "2026-12-25",
      reference: "Correction",
      reason: "Synthetic correction",
    });
    expect(
      (await snap()).operations.lots.find((l: any) => l.code === "EXPIRED")
        .remaining_value,
    ).toBe("40.0000");
  });
  it("permits controlled production without exposing a general journal API", async () => {
    await opening();
    await user(production);
    await make();
    const s = (
      await db.query<{ v: any }>("select public.operation_snapshot($1) v", [c])
    ).rows[0].v;
    expect(s.lots[0].remaining_value).toBeNull();
    expect(s.suppliers).toHaveLength(0);
    expect(s.events[0].amount).toBeNull();
    await rejected(
      () => db.query("select public.business_snapshot($1)", [c]),
      /Not authorized/,
    );
    await rejected(
      () =>
        db.query("select cane_private.post_internal($1,$2,$3,$4,$5,$6,null)", [
          c,
          randomUUID(),
          "2026-12-24",
          "BAD",
          "BAD",
          "[]",
        ]),
      /permission denied/,
    );
    await rejected(
      () =>
        db.query("select public.post_journal($1,$2,$3,$4,$5,$6)", [
          c,
          randomUUID(),
          "2026-12-24",
          "BAD",
          "BAD",
          "[]",
        ]),
      /Not authorized/,
    );
    await rejected(
      () => cmd({ action: "expense", id: randomUUID(), date: "2026-12-24" }),
      /Not authorized/,
    );
  });
  it("rejects foreign tenants, anonymous calls and direct writes", async () => {
    await rejected(
      () => cmd({ action: "item", id: randomUUID() }, randomUUID(), other),
      /Not authorized/,
    );
    await rejected(
      () => db.query("select public.operation_snapshot($1)", [other]),
      /Not authorized/,
    );
    await rejected(
      () => db.exec("select * from public.stock_lots"),
      /permission denied/,
    );
    await user(sales);
    await rejected(
      () => db.query("select public.operation_snapshot($1)", [c]),
      /Not authorized/,
    );
    await db.exec("set local role anon");
    await rejected(
      () => db.query("select public.operation_snapshot($1)", [c]),
      /permission denied/,
    );
  });
  it("requires recipe revisions, explains variance and prevents retroactive stock edits", async () => {
    await opening();
    await rejected(() => make({ recipe_version: 2 }), /Recipe changed/);
    await rejected(
      () =>
        make({
          notes: "",
          inputs: [
            { item_id: raw, quantity: "2" },
            { item_id: pack, quantity: "4" },
          ],
        }),
      /Explain/,
    );
    await make({ date: "2026-12-25" });
    await rejected(
      () =>
        cmd({
          action: "waste",
          id: randomUUID(),
          date: "2026-12-24",
          reference: "Backdate",
          item_id: raw,
          quantity: "1",
        }),
      /latest stock/,
    );
    await rejected(
      () =>
        cmd({
          action: "item",
          id: raw,
          version: 1,
          sku: "SYN-RAW",
          name: "Synthetic cane",
          kind: "raw",
          unit: "litre",
          minimum: "0",
          active: true,
        }),
      /cannot change/,
    );
  });
});
it("allocates recorded labour and overhead once, flows absorbed costs to COGS, and protects reversals", async () => {
  await opening();
  const batch = await make(),
    expense = await cmd({
      action: "expense",
      id: randomUUID(),
      date: "2026-12-24",
      due_date: "2026-12-31",
      reference: "Synthetic labour bill",
      supplier_id: supplier,
      expense_account: accounts.expense,
      amount: "8",
    });
  const key = randomUUID(),
    allocation = {
      action: "cost_allocation",
      id: randomUUID(),
      date: "2026-12-25",
      reference: "Synthetic absorbed labour",
      expense_id: expense,
      batch_id: batch,
      category: "labour",
      amount: "8",
    };
  await cmd(allocation, key);
  await cmd(allocation, key);
  let s = await snap();
  expect(s.operations.lots.find((l: any) => l.event_id === batch).value).toBe(
    "12.0000",
  );
  await rejected(
    () =>
      cmd({
        ...allocation,
        id: randomUUID(),
        reference: "Too much",
        amount: "1",
      }),
    /exceeds/,
  );
  await rejected(
    () =>
      cmd({
        action: "reverse",
        id: randomUUID(),
        event_id: batch,
        date: "2026-12-25",
        reference: "Reverse",
        reason: "Synthetic correction",
      }),
    /allocations/,
  );
  await rejected(
    () =>
      cmd({
        action: "reverse",
        id: randomUUID(),
        event_id: expense,
        date: "2026-12-25",
        reference: "Reverse",
        reason: "Synthetic correction",
      }),
    /allocations/,
  );
  const { reportAt } = await import("../src/features/operations/reports");
  const { parseSnapshot } = await import("../src/features/accounting/api");
  const { parseSales } = await import("../src/features/sales/model");
  const { parseOperations, summarize } =
    await import("../src/features/operations/model");
  const business = {
    ledger: parseSnapshot(s.ledger),
    sales: parseSales(s.sales),
    operations: parseOperations(s.operations),
  };
  const { performance } =
    await import("../src/features/operations/performance");
  expect(
    performance(business.operations, "2026-12-01", "2026-12-24").batches[0]
      .cost,
  ).toBe(40000n);
  expect(
    performance(business.operations, "2026-12-01", "2026-12-25").batches[0]
      .cost,
  ).toBe(120000n);
  const before = reportAt(business, "2026-12-01", "2026-12-24");
  expect(summarize(before.snapshot).stockValue).toBe(900000n);
  expect(before.expenses).toBe(80000n);
  const after = reportAt(business, "2026-12-25", "2026-12-25");
  expect(summarize(after.snapshot).stockValue).toBe(980000n);
  expect(after.expenses).toBe(-80000n);
  expect(summarize(after.snapshot).balanceDifference).toBe(0n);
  await sale({
    action: "draft",
    id: invoice,
    version: 0,
    customer_id: customer,
    date: "2026-12-25",
    due_date: "2026-12-31",
    lines: [{ product_id: product, quantity: "3" }],
  });
  await post();
  s = await snap();
  expect(
    s.operations.lots.find((l: any) => l.event_id === batch).remaining_value,
  ).toBe("3.0000");
  await rejected(
    () =>
      cmd({
        action: "reverse",
        id: randomUUID(),
        event_id: allocation.id,
        date: "2026-12-25",
        reference: "Reverse",
        reason: "Synthetic correction",
      }),
    /used/,
  );
  await sale({
    action: "cancel",
    id: invoice,
    version: 2,
    date: "2026-12-26",
    reason: "Synthetic cancellation",
  });
  await cmd({
    action: "reverse",
    id: randomUUID(),
    event_id: allocation.id,
    date: "2026-12-26",
    reference: "Reverse",
    reason: "Synthetic correction",
  });
  s = await snap();
  expect(s.operations.lots.find((l: any) => l.event_id === batch).value).toBe(
    "4.0000",
  );
  await user(production);
  await rejected(
    () => cmd({ ...allocation, id: randomUUID() }),
    /Not authorized/,
  );
});
it("restores a connected manufacturing and sales cycle with request replay and audit records", async () => {
  await opening();
  await make();
  await draft();
  await post();
  await sale({
    action: "receipt",
    id: randomUUID(),
    invoice_id: invoice,
    date: "2026-12-25",
    amount: "10",
    method: "bank",
    reference: "Synthetic recovery receipt",
  });
  const exported = (
    await db.query<{ s: any }>("select public.company_export($1) s", [c])
  ).rows[0].s;
  exported.files = [];
  const { recoveryTarget } = await import("./recovery-fixture");
  const { restoreCompany } = await import("../scripts/recovery-core.mjs");
  const target = await recoveryTarget([admin]);
  try {
    const result = await restoreCompany(target, exported);
    expect(result.inventoryReconciled).toBe(true);
    expect(result.stockValue).toBe("87.0000");
    expect(result.counts.sales_requests).toBeGreaterThan(0);
    expect(result.counts.audit_events).toBeGreaterThan(0);
    expect(
      (await target.query("select amount::text from public.sales_receipts"))
        .rows[0].amount,
    ).toBe("10.0000");
  } finally {
    await target.close();
  }
}, 30000);
it("reports historical invoice and supplier balances using receipt and reversal posting dates", async () => {
  const bill = await cmd({
    action: "expense",
    id: randomUUID(),
    date: "2026-12-24",
    due_date: "2026-12-31",
    reference: "Synthetic historical bill",
    supplier_id: supplier,
    expense_account: accounts.expense,
    amount: "20",
  });
  const payment = await cmd({
    action: "payment",
    id: randomUUID(),
    date: "2026-12-25",
    reference: "Synthetic historical payment",
    document_id: bill,
    amount: "5",
    method: "bank",
  });
  await opening();
  await make();
  await draft();
  await post();
  const receipt = randomUUID();
  await sale({
    action: "receipt",
    id: receipt,
    invoice_id: invoice,
    date: "2026-12-25",
    amount: "10",
    method: "bank",
    reference: "Synthetic historical receipt",
  });
  await sale({
    action: "reverse_receipt",
    id: receipt,
    date: "2026-12-26",
    reason: "Synthetic reversal",
  });
  await cmd({
    action: "reverse",
    id: randomUUID(),
    event_id: payment,
    date: "2026-12-26",
    reference: "Reverse",
    reason: "Synthetic reversal",
  });
  const s = await snap();
  const { parseSnapshot } = await import("../src/features/accounting/api"),
    { parseSales } = await import("../src/features/sales/model"),
    { parseOperations, summarize } =
      await import("../src/features/operations/model"),
    { reportAt } = await import("../src/features/operations/reports");
  const b = {
    ledger: parseSnapshot(s.ledger),
    sales: parseSales(s.sales),
    operations: parseOperations(s.operations),
  };
  expect(
    summarize(reportAt(b, "2026-12-01", "2026-12-24").snapshot),
  ).toMatchObject({ ar: 600000n, ap: 200000n });
  expect(
    summarize(reportAt(b, "2026-12-25", "2026-12-25").snapshot),
  ).toMatchObject({ ar: 500000n, ap: 150000n });
  expect(
    summarize(reportAt(b, "2026-12-26", "2026-12-26").snapshot),
  ).toMatchObject({ ar: 600000n, ap: 200000n });
});
async function plan(
  command: Record<string, unknown>,
  key = randomUUID(),
  tenant = c,
) {
  return (
    await db.query<{ id: string }>(
      "select public.planning_command($1,$2,$3::jsonb) id",
      [tenant, key, JSON.stringify(command)],
    )
  ).rows[0].id;
}
const planDraft = (kind: string, overrides: Record<string, unknown> = {}) => ({
  action: "save",
  kind,
  id: randomUUID(),
  version: 0,
  reference: "Synthetic plan " + randomUUID(),
  date: "2026-12-24",
  valid_until: "2099-12-31",
  notes: "Synthetic reviewed plan",
  ...overrides,
});
it("issues a quotation and converts exactly once to an unposted invoice draft", async () => {
  const d = planDraft("quotation", {
    party_id: customer,
    lines: [{ product_id: product, quantity: "2" }],
  });
  await plan(d);
  await plan({ action: "issue", id: d.id, kind: d.kind, version: 1 });
  const key = randomUUID(),
    conversion = {
      action: "convert",
      id: d.id,
      kind: d.kind,
      version: 2,
      result_id: invoice,
      date: "2026-12-24",
      due_date: "2026-12-31",
    };
  await plan(conversion, key);
  await plan(conversion, key);
  const s = await snap();
  expect(s.sales.invoices).toHaveLength(1);
  expect(s.sales.invoices[0]).toMatchObject({
    state: "draft",
    total: "40.0000",
  });
  expect(s.ledger.journals).toHaveLength(0);
  await rejected(
    () => plan({ ...conversion, result_id: randomUUID() }),
    /changed/,
  );
  await user(sales);
  expect(
    (await db.query<{ s: any }>("select public.planning_snapshot($1) s", [c]))
      .rows[0].s,
  ).toHaveLength(1);
  await rejected(
    () => plan(planDraft("budget", { lines: [] })),
    /role not authorized/,
  );
});
it("requires a reviewed replacement if a quoted product price changes", async () => {
  const d = planDraft("quotation", {
    party_id: customer,
    lines: [{ product_id: product, quantity: "2" }],
  });
  await plan(d);
  await plan({ action: "issue", id: d.id, kind: d.kind, version: 1 });
  await sale({
    action: "product",
    id: product,
    version: 1,
    name: "Synthetic juice",
    sku: "SYN-250",
    size_ml: 250,
    price: "25",
    active: true,
  });
  await rejected(
    () =>
      plan({
        action: "convert",
        id: d.id,
        kind: d.kind,
        version: 2,
        result_id: invoice,
        date: "2026-12-24",
        due_date: "2026-12-31",
      }),
    /price changed/,
  );
});
it("receives a whole issued purchase order atomically with actual cost variance", async () => {
  const d = planDraft("purchase_order", {
    party_id: supplier,
    lines: [{ item_id: raw, quantity: "2", unit_cost: "2" }],
  });
  await plan(d);
  await plan({ action: "issue", id: d.id, kind: d.kind, version: 1 });
  const key = randomUUID(),
    command = {
      action: "convert",
      kind: d.kind,
      id: d.id,
      version: 2,
      result_id: randomUUID(),
      date: "2026-12-24",
      due_date: "2026-12-31",
      reference: "SYN-PO-RECEIPT",
      notes: "Reviewed supplier cost change",
      lines: [
        {
          item_id: raw,
          quantity: "2",
          unit_cost: "3",
          lot: "SYN-PO-LOT",
          expiry: "2026-12-31",
        },
      ],
    };
  await plan(command, key);
  await plan(command, key);
  const s = await snap();
  expect(s.operations.lots).toHaveLength(1);
  expect(s.operations.lots[0].value).toBe("6.0000");
  expect(s.operations.events[0].amount).toBe("6.0000");
  expect(
    (await db.query<{ s: any }>("select public.planning_snapshot($1) s", [c]))
      .rows[0].s[0].state,
  ).toBe("converted");
});
it("rolls back order conversion when a receipt has invalid or duplicate batch data", async () => {
  await opening();
  const d = planDraft("purchase_order", {
    party_id: supplier,
    lines: [{ item_id: raw, quantity: "2", unit_cost: "2" }],
  });
  await plan(d);
  await plan({ action: "issue", id: d.id, kind: d.kind, version: 1 });
  await rejected(
    () =>
      plan({
        action: "convert",
        kind: d.kind,
        id: d.id,
        version: 2,
        result_id: randomUUID(),
        date: "2026-12-24",
        due_date: "2026-12-31",
        reference: "SYN-PO-BAD",
        lines: [
          {
            item_id: raw,
            quantity: "2",
            unit_cost: "2",
            lot: "SYN-RAW-LOT",
            expiry: "2026-12-31",
          },
        ],
      }),
    /unique/,
  );
  expect(
    (await db.query<{ s: any }>("select public.planning_snapshot($1) s", [c]))
      .rows[0].s[0].state,
  ).toBe("issued");
  expect((await snap()).operations.events).toHaveLength(1);
});
it("production workers complete an issued production order with reviewed actual consumption", async () => {
  await opening();
  await user(production);
  const d = planDraft("production_order", { recipe_id: recipe, quantity: "4" });
  await plan(d);
  await plan({ action: "issue", id: d.id, kind: d.kind, version: 1 });
  const completion = {
    action: "convert",
    kind: d.kind,
    id: d.id,
    version: 2,
    result_id: randomUUID(),
    date: "2026-12-24",
    reference: "SYN-ORDER-BATCH",
    output_quantity: "4",
    lot: "SYN-ORDER-LOT",
    expiry: "2026-12-31",
    inputs: [
      { item_id: raw, quantity: "1" },
      { item_id: pack, quantity: "4" },
    ],
    notes: "Actual reviewed output",
  };
  await rejected(
    () => plan({ ...completion, output_quantity: "3" }),
    /planned quantity/,
  );
  await plan(completion);
  const state = (
    await db.query<{ s: any }>("select public.operation_snapshot($1) s", [c])
  ).rows[0].s;
  expect(
    state.lots.find((l: any) => l.code === "SYN-ORDER-LOT").remaining,
  ).toBe("4.0000");
  expect(
    state.lots.find((l: any) => l.code === "SYN-ORDER-LOT").value,
  ).toBeNull();
});
it("budgets remain nonposting reviewed documents and enforce role, version and tenant boundaries", async () => {
  const d = planDraft("budget", {
    lines: [
      { account_id: accounts.revenue, amount: "120" },
      { account_id: accounts.expense, amount: "20" },
    ],
  });
  await plan(d);
  await rejected(() => plan({ ...d, version: 0 }), /changed/);
  await plan({ action: "issue", id: d.id, kind: d.kind, version: 1 });
  await rejected(() => plan({ ...d, version: 2 }), /Only drafts/);
  await rejected(
    () => plan({ ...d, id: randomUUID() }, randomUUID(), other),
    /Not authorized/,
  );
  await rejected(
    () =>
      db.exec(
        `update public.business_documents set notes='bad' where id='${d.id}'`,
      ),
    /permission denied/,
  );
  expect((await snap()).ledger.journals).toHaveLength(0);
  await user(production);
  expect(
    (await db.query<{ s: any }>("select public.planning_snapshot($1) s", [c]))
      .rows[0].s,
  ).toHaveLength(0);
});
async function flow(
  command: Record<string, unknown>,
  key = randomUUID(),
  tenant = c,
) {
  return (
    await db.query<{ id: string }>(
      "select public.sales_extra_command($1,$2,$3::jsonb) id",
      [tenant, key, JSON.stringify(command)],
    )
  ).rows[0].id;
}
const actualToday = () => new Date().toISOString().slice(0, 10);
async function currentPeriod() {
  await db.exec("reset role");
  const date = actualToday();
  if (
    !(
      await db.query(
        "select 1 from public.fiscal_periods where company_id=$1 and $2::date between starts_on and ends_on",
        [c, date],
      )
    ).rows.length
  )
    await db.query(
      "insert into public.fiscal_periods(company_id,name,starts_on,ends_on) values($1,'Synthetic current period',date_trunc('month',$2::date)::date,(date_trunc('month',$2::date)+interval '1 month - 1 day')::date)",
      [c, date],
    );
  await user();
}
const checkout = (overrides: Record<string, unknown> = {}) => ({
  action: "checkout",
  id: randomUUID(),
  invoice_id: randomUUID(),
  receipt_id: randomUUID(),
  date: actualToday(),
  customer_id: customer,
  pricing: "retail",
  lines: [{ product_id: product, quantity: "3" }],
  method: "cash",
  reference: "Synthetic checkout " + randomUUID(),
  expected_total: "60",
  tendered: "100",
  ...overrides,
});
async function wholesale(price: string | null = "12.5") {
  await sale({
    action: "product",
    id: product,
    version: 1,
    name: "Synthetic juice",
    sku: "SYN-250",
    size_ml: 250,
    price: "20",
    wholesale_price: price,
    active: true,
  });
}
it("uses reviewed wholesale prices and rejects an unconfigured price channel", async () => {
  await rejected(
    () =>
      sale({
        action: "draft",
        id: invoice,
        version: 0,
        customer_id: customer,
        date: "2026-12-24",
        due_date: "2026-12-31",
        pricing: "wholesale",
        lines: [{ product_id: product, quantity: "3" }],
      }),
    /not configured/,
  );
  await wholesale();
  await sale({
    action: "draft",
    id: invoice,
    version: 0,
    customer_id: customer,
    date: "2026-12-24",
    due_date: "2026-12-31",
    pricing: "wholesale",
    lines: [{ product_id: product, quantity: "3" }],
  });
  const s = await snap();
  expect(s.sales.invoices[0]).toMatchObject({
    pricing: "wholesale",
    total: "37.5000",
  });
  expect(s.sales.products[0].wholesale_price).toBe("12.5000");
});
it("cashiers record paid POS sales atomically with exact cash change and stock cost", async () => {
  await currentPeriod();
  await opening();
  await make({ expiry: "2099-12-31" });
  await user(sales);
  const command = checkout(),
    key = randomUUID();
  await flow(command, key);
  await flow(command, key);
  await rejected(() => flow({ ...command, tendered: "101" }, key), /Retry key/);
  await rejected(
    () => sale({ action: "post", id: command.invoice_id, version: 2 }),
    /Not authorized/,
  );
  await rejected(
    () =>
      db.query("select cane_private.invoice_post_internal($1,$2,1,$3)", [
        c,
        command.invoice_id,
        randomUUID(),
      ]),
    /permission denied/,
  );
  const s = (
    await db.query<{ s: any }>("select public.sales_snapshot($1) s", [c])
  ).rows[0].s;
  expect(s.invoices[0]).toMatchObject({
    state: "posted",
    total: "60.0000",
    paid: "60.0000",
    credited: "0",
  });
  expect(s.checkouts).toHaveLength(1);
  expect(s.checkouts[0]).toMatchObject({
    tendered: "100.0000",
    change: "40.0000",
  });
  await user();
  const b = await snap();
  expect(
    b.operations.lots.find((l: any) => l.code === "SYN-FIN-LOT")
      .remaining_value,
  ).toBe("1.0000");
});
it("rolls back checkout drafts, numbering and stock on price, tender or inventory failure", async () => {
  await currentPeriod();
  await opening();
  await make({ expiry: "2099-12-31" });
  const before = await snap();
  await rejected(
    () => flow(checkout({ expected_total: "59" })),
    /price changed/,
  );
  await rejected(() => flow(checkout({ tendered: "59" })), /cover/);
  await rejected(
    () => flow(checkout({ method: "bank", tendered: "100" })),
    /only cash/,
  );
  await rejected(
    () =>
      flow(
        checkout({
          lines: [{ product_id: product, quantity: "5" }],
          expected_total: "100",
          tendered: "100",
        }),
      ),
    /Insufficient/,
  );
  const after = await snap();
  expect(after.sales.invoices).toHaveLength(0);
  expect(after.ledger.journals).toHaveLength(before.ledger.journals.length);
  expect(after.operations.lots).toEqual(before.operations.lots);
});
it("enforces checkout tenant/role boundaries and expired-stock protection", async () => {
  await currentPeriod();
  await opening();
  await make({ expiry: "2026-12-26" });
  await rejected(() => flow(checkout()), /Insufficient/);
  await rejected(() => flow(checkout(), randomUUID(), other), /Not authorized/);
  await user(production);
  await rejected(() => flow(checkout()), /Not authorized/);
  await user(sales);
  await rejected(() => flow({ action: "credit", id: randomUUID() }), /Finance/);
});
it("posts unpaid-balance credit allowances without restocking and prevents overcollection", async () => {
  await currentPeriod();
  await opening();
  await make({ expiry: "2099-12-31" });
  await draft();
  await post();
  const note = randomUUID(),
    key = randomUUID();
  const command = {
    action: "credit",
    id: note,
    invoice_id: invoice,
    date: actualToday(),
    reference: "SYN-CREDIT",
    reason: "Synthetic commercial allowance; no stock return",
    amount: "20",
    expected_due: "60",
  };
  await flow(command, key);
  await flow(command, key);
  await rejected(
    () =>
      sale({
        action: "receipt",
        id: randomUUID(),
        invoice_id: invoice,
        date: actualToday(),
        amount: "41",
        method: "bank",
        reference: "Too much",
      }),
    /outstanding/,
  );
  await sale({
    action: "receipt",
    id: randomUUID(),
    invoice_id: invoice,
    date: actualToday(),
    amount: "40",
    method: "bank",
    reference: "Synthetic net payment",
  });
  let s = await snap();
  expect(s.sales.invoices[0]).toMatchObject({
    paid: "40.0000",
    credited: "20.0000",
  });
  expect(
    s.operations.lots.find((l: any) => l.code === "SYN-FIN-LOT").remaining,
  ).toBe("1.0000");
  await rejected(
    () =>
      flow({
        ...command,
        id: randomUUID(),
        reference: "Overcredit",
        expected_due: "0",
        amount: "1",
      }),
    /unpaid balance/,
  );
  await rejected(
    () =>
      sale({
        action: "cancel",
        id: invoice,
        date: actualToday(),
        reason: "Synthetic cancel",
      }),
    /credit notes/,
  );
  await rejected(
    () =>
      db.query("select public.reverse_journal($1,$2,$3,$4,$5)", [
        c,
        s.sales.credits[0].journal_id,
        randomUUID(),
        actualToday(),
        "Synthetic correction",
      ]),
    /credit note correction/,
  );
  await flow({
    action: "reverse_credit",
    id: note,
    date: actualToday(),
    reason: "Synthetic reviewed reversal",
  });
  s = await snap();
  expect(s.sales.invoices[0].credited).toBe("0");
  expect(s.sales.credits[0].reversal_id).toBeTruthy();
});
it("rejects stale reviewed balances and preserves immutable credit facts", async () => {
  await opening();
  await make({ expiry: "2099-12-31" });
  await draft();
  await post();
  const command = {
    action: "credit",
    id: randomUUID(),
    invoice_id: invoice,
    date: "2026-12-24",
    reference: "SYN-CREDIT-FACTS",
    reason: "Synthetic allowance",
    amount: "0.0001",
    expected_due: "59",
  };
  await rejected(() => flow(command), /balance changed/);
  await flow({ ...command, expected_due: "60" });
  await db.exec("reset role");
  await rejected(
    () =>
      db.query("update public.sales_credit_notes set amount=2 where id=$1", [
        command.id,
      ]),
    /immutable/,
  );
  await user();
  const s = await snap();
  expect(s.sales.credits[0].amount).toBe("0.0001");
});
const schedule = (overrides: Record<string, unknown> = {}) => ({
  action: "schedule_save",
  id: randomUUID(),
  version: 0,
  name: "Synthetic recurring order",
  customer_id: customer,
  pricing: "retail",
  lines: [{ product_id: product, quantity: "1" }],
  starts_on: "2024-01-31",
  ends_on: null,
  interval_months: 1,
  terms_days: 7,
  active: true,
  ...overrides,
});
it("generates recurring drafts once, clamps month-end dates and uses current reviewed prices", async () => {
  const d = schedule();
  await flow(d);
  const key = randomUUID(),
    generate = {
      action: "schedule_generate",
      id: d.id,
      version: 1,
      invoice_id: randomUUID(),
    };
  await flow(generate, key);
  await flow(generate, key);
  let s = await snap();
  expect(s.sales.schedules[0].next_date).toBe("2024-02-29");
  expect(s.sales.invoices[0].due_date).toBe("2024-02-07");
  await sale({
    action: "product",
    id: product,
    version: 1,
    name: "Synthetic juice",
    sku: "SYN-250",
    size_ml: 250,
    price: "25",
    active: true,
  });
  await flow({
    action: "schedule_generate",
    id: d.id,
    version: 2,
    invoice_id: randomUUID(),
  });
  s = await snap();
  expect(s.sales.schedules[0].next_date).toBe("2024-03-31");
  expect(
    s.sales.invoices.find((i: any) => i.invoice_date === "2024-02-29").total,
  ).toBe("25.0000");
  expect(s.sales.occurrences).toHaveLength(2);
  expect(s.ledger.journals).toHaveLength(0);
  await rejected(
    () => flow({ ...d, version: 3, interval_months: 2 }),
    /cadence is immutable/,
  );
});
it("does not generate future or paused schedules and freezes reviewed wholesale quotations", async () => {
  const d = schedule({ starts_on: "2099-01-31" });
  await flow(d);
  await rejected(
    () =>
      flow({
        action: "schedule_generate",
        id: d.id,
        version: 1,
        invoice_id: randomUUID(),
      }),
    /No due active/,
  );
  await wholesale("15");
  const q = planDraft("quotation", {
    pricing: "wholesale",
    party_id: customer,
    lines: [{ product_id: product, quantity: "2" }],
  });
  await plan(q);
  await plan({ action: "issue", id: q.id, kind: q.kind, version: 1 });
  await plan({
    action: "convert",
    id: q.id,
    kind: q.kind,
    version: 2,
    result_id: invoice,
    date: "2026-12-24",
    due_date: "2026-12-31",
  });
  const s = await snap();
  expect(s.sales.invoices[0]).toMatchObject({
    pricing: "wholesale",
    total: "30.0000",
  });
});
it("restores checkout, credit and recurring source records with exact amounts", async () => {
  await currentPeriod();
  await opening();
  await make({ expiry: "2099-12-31" });
  await flow(
    checkout({
      lines: [{ product_id: product, quantity: "1" }],
      expected_total: "20",
      tendered: "20",
    }),
  );
  await sale({
    action: "draft",
    id: invoice,
    version: 0,
    customer_id: customer,
    date: actualToday(),
    due_date: actualToday(),
    lines: [{ product_id: product, quantity: "3" }],
  });
  await post();
  await flow({
    action: "credit",
    id: randomUUID(),
    invoice_id: invoice,
    date: actualToday(),
    reference: "SYN-RESTORE-CN",
    reason: "Synthetic credit allowance",
    amount: "5",
    expected_due: "60",
  });
  const d = schedule();
  await flow(d);
  await flow({
    action: "schedule_generate",
    id: d.id,
    version: 1,
    invoice_id: randomUUID(),
  });
  const exported = (
    await db.query<{ s: any }>("select public.company_export($1) s", [c])
  ).rows[0].s;
  exported.files = [];
  const { recoveryTarget } = await import("./recovery-fixture"),
    { restoreCompany } = await import("../scripts/recovery-core.mjs");
  const target = await recoveryTarget([admin]);
  try {
    const restored = await restoreCompany(target, exported);
    expect(restored.inventoryReconciled).toBe(true);
    expect(restored.counts.pos_sales).toBe(1);
    expect(restored.counts.sales_credit_notes).toBe(1);
    expect(restored.counts.sales_schedule_occurrences).toBe(1);
  } finally {
    await target.close();
  }
}, 30000);
it("keeps dated receivables and revenue aligned through a credit and its reversal", async () => {
  await opening();
  await make();
  await draft();
  await post();
  const id = randomUUID();
  await flow({
    action: "credit",
    id,
    invoice_id: invoice,
    date: "2026-12-25",
    reference: "SYN-DATED-CN",
    reason: "Synthetic dated allowance",
    amount: "10",
    expected_due: "60",
  });
  await flow({
    action: "reverse_credit",
    id,
    date: "2026-12-26",
    reason: "Synthetic dated correction",
  });
  const s = await snap();
  const { parseSnapshot } = await import("../src/features/accounting/api"),
    { parseSales } = await import("../src/features/sales/model"),
    { parseOperations, summarize } =
      await import("../src/features/operations/model"),
    { reportAt } = await import("../src/features/operations/reports");
  const b = {
    ledger: parseSnapshot(s.ledger),
    sales: parseSales(s.sales),
    operations: parseOperations(s.operations),
  };
  for (const [date, ar, revenue] of [
    ["2026-12-24", 600000n, 600000n],
    ["2026-12-25", 500000n, 500000n],
    ["2026-12-26", 600000n, 600000n],
  ] as const) {
    const r = reportAt(b, "2026-12-01", date);
    expect(summarize(r.snapshot).ar).toBe(ar);
    expect(r.revenue).toBe(revenue);
    expect(summarize(r.snapshot).balanceDifference).toBe(0n);
  }
});
async function cashJournal(
  lines: Record<string, string>[],
  date = "2026-12-24",
) {
  return (
    await db.query<{ id: string }>(
      "select public.post_journal($1,$2,$3,$4,$5,$6::jsonb) id",
      [
        c,
        randomUUID(),
        date,
        "SYN-CF-" + randomUUID(),
        "Synthetic cash flow",
        JSON.stringify(lines),
      ],
    )
  ).rows[0].id;
}
async function reviewCash(
  command: Record<string, unknown>,
  key = randomUUID(),
  tenant = c,
) {
  return db.query("select public.review_cash_flow($1,$2,$3::jsonb)", [
    tenant,
    key,
    JSON.stringify(command),
  ]);
}
async function businessParsed() {
  const s = await snap();
  const { parseSnapshot } = await import("../src/features/accounting/api"),
    { parseSales } = await import("../src/features/sales/model"),
    { parseOperations } = await import("../src/features/operations/model");
  return {
    ledger: parseSnapshot(s.ledger),
    sales: parseSales(s.sales),
    operations: parseOperations(s.operations),
    cashFlowReviews: s.cashFlowReviews,
  };
}
it("classifies mixed cash activity exactly, replays safely and inherits dated reversals", async () => {
  const j = await cashJournal([
    { account_id: accounts.cash, debit: "100", credit: "0" },
    { account_id: accounts.opening, debit: "0", credit: "100" },
  ]);
  const command = {
      journal_id: j,
      version: 0,
      reason: "Synthetic reviewed capital",
      lines: [{ category: "financing", inflow: "100", outflow: "0" }],
    },
    key = randomUUID();
  await reviewCash(command, key);
  await reviewCash(command, key);
  await rejected(
    () => reviewCash({ ...command, reason: "Changed reason" }, key),
    /Retry key/,
  );
  await rejected(() => reviewCash(command), /changed/);
  await db.query("select public.reverse_journal($1,$2,$3,$4,$5)", [
    c,
    j,
    randomUUID(),
    "2026-12-25",
    "Synthetic correction",
  ]);
  const { cashFlow } = await import("../src/features/operations/cash-flow");
  const b = await businessParsed();
  let r = cashFlow(b, "2026-12-24", "2026-12-24");
  expect(r.sums.financing.inflow).toBe(1000000n);
  expect(r.missing).toBe(0);
  expect(r.difference).toBe(0n);
  r = cashFlow(b, "2026-12-25", "2026-12-25");
  expect(r.opening).toBe(1000000n);
  expect(r.sums.financing.outflow).toBe(1000000n);
  expect(r.closing).toBe(0n);
  expect(r.difference).toBe(0n);
  const reversal = b.ledger.journals.find((x) => x.reversalOf === j)!;
  await rejected(
    () => reviewCash({ ...command, journal_id: reversal.id }),
    /original posted/,
  );
});
it("preserves gross mixed flows, flags zero-net unknowns and excludes genuine transfers", async () => {
  const j = await cashJournal([
    { account_id: accounts.cash, debit: "30", credit: "0" },
    { account_id: accounts.bank, debit: "0", credit: "30" },
    { account_id: accounts.expense, debit: "10", credit: "0" },
    { account_id: accounts.revenue, debit: "0", credit: "10" },
  ]);
  const { cashFlow } = await import("../src/features/operations/cash-flow");
  expect(
    cashFlow(await businessParsed(), "2026-12-01", "2026-12-31").missing,
  ).toBe(1);
  await rejected(
    () =>
      reviewCash({
        journal_id: j,
        version: 0,
        reason: "Synthetic excess",
        lines: [{ category: "operating", inflow: "31", outflow: "31" }],
      }),
    /cannot exceed/,
  );
  await reviewCash({
    journal_id: j,
    version: 0,
    reason: "Synthetic gross external flow and internal transfer",
    lines: [
      { category: "operating", inflow: "10", outflow: "0" },
      { category: "investing", inflow: "0", outflow: "10" },
    ],
  });
  await cashJournal([
    { account_id: accounts.cash, debit: "7", credit: "0" },
    { account_id: accounts.bank, debit: "0", credit: "7" },
  ]);
  const r = cashFlow(await businessParsed(), "2026-12-01", "2026-12-31");
  expect(r.rows.filter((x) => x.transfer)).toHaveLength(1);
  expect(r.sums.operating.inflow).toBe(100000n);
  expect(r.sums.investing.outflow).toBe(100000n);
  expect(r.missing).toBe(0);
  expect(r.difference).toBe(0n);
  await rejected(
    () =>
      reviewCash({
        journal_id: j,
        version: 1,
        reason: "Bad decimals",
        lines: [{ category: "operating", inflow: 10, outflow: "10" }],
      }),
    /decimal strings/,
  );
});
it("protects cash review roles, tenants, stale mappings and recoverable audit facts", async () => {
  const j = await cashJournal([
    { account_id: accounts.cash, debit: "10", credit: "0" },
    { account_id: accounts.opening, debit: "0", credit: "10" },
  ]);
  const command = {
    journal_id: j,
    version: 0,
    reason: "Synthetic review",
    lines: [{ category: "financing", inflow: "10", outflow: "0" }],
  };
  await user(sales);
  await rejected(() => reviewCash(command), /Not authorized/);
  await user(production);
  await rejected(() => reviewCash(command), /Not authorized/);
  await user();
  await rejected(
    () => reviewCash(command, randomUUID(), other),
    /Not authorized/,
  );
  await reviewCash(command);
  await rejected(
    () =>
      db.query(
        "update public.cash_flow_reviews set reason=$1 where company_id=$2",
        ["Tamper", c],
      ),
    /permission denied/,
  );
  await db.exec("set local role anon");
  await rejected(() => reviewCash(command), /permission denied/);
  await db.exec("set local role authenticated");
  await rejected(
    () => db.query("select * from public.cash_flow_reviews"),
    /permission denied/,
  );
  const b = await businessParsed(),
    { cashFlow } = await import("../src/features/operations/cash-flow");
  b.sales.settings!.cash = accounts.raw;
  expect(cashFlow(b, "2026-12-01", "2026-12-31").missing).toBe(1);
  b.sales.settings!.cash = accounts.cash;
  b.sales.settings!.bank = accounts.raw;
  expect(cashFlow(b, "2026-12-01", "2026-12-31").rows[0].problem).toMatch(
    /mappings changed/,
  );
  const exported = (
    await db.query<{ s: any }>("select public.company_export($1) s", [c])
  ).rows[0].s;
  exported.files = [];
  const { recoveryTarget } = await import("./recovery-fixture"),
    { restoreCompany } = await import("../scripts/recovery-core.mjs");
  const target = await recoveryTarget([admin]);
  try {
    const restored = await restoreCompany(target, exported);
    expect(restored.counts.cash_flow_reviews).toBe(1);
    expect(restored.counts.cash_flow_requests).toBe(1);
  } finally {
    await target.close();
  }
}, 30000);
it("compares immutable recipe inputs and dated allocations without revealing production costs", async () => {
  await opening();
  await make({
    inputs: [
      { item_id: raw, quantity: "2" },
      { item_id: pack, quantity: "4" },
    ],
    notes: "Synthetic higher cane use",
  });
  const { performance } =
    await import("../src/features/operations/performance");
  const b = await businessParsed(),
    e = b.operations.events.find((x) => x.kind === "production")!;
  let p = performance(b.operations, "2026-12-01", "2026-12-24");
  expect(p.output).toBe(40000n);
  expect(p.batches[0].inputs.find((x) => x.id === raw)).toMatchObject({
    expected: 10000n,
    actual: 20000n,
    variance: 10000n,
    index: "50.00%",
  });
  await user(production);
  let s = (
    await db.query<{ s: any }>("select public.operation_snapshot($1) s", [c])
  ).rows[0].s;
  expect(s.events[0].detail.recipe.version).toBe(1);
  expect(s.events[0].amount).toBe(null);
  expect(s.events[0].detail.consumed).toBeUndefined();
  expect(s.events[0].detail.inbound[0].cost).toBeUndefined();
  p = performance(s, "2026-12-01", "2026-12-24");
  expect(p.batches[0].cost).toBe(null);
  expect(p.batches[0].complete).toBe(true);
  await user();
  await cmd({
    action: "reverse",
    id: randomUUID(),
    event_id: e.id,
    date: "2026-12-25",
    reference: "SYN-PERF-REVERSE",
    reason: "Synthetic correction",
  });
  s = (
    await db.query<{ s: any }>("select public.operation_snapshot($1) s", [c])
  ).rows[0].s;
  expect(performance(s, "2026-12-01", "2026-12-24").batches).toHaveLength(1);
  expect(performance(s, "2026-12-01", "2026-12-25").batches).toHaveLength(0);
});
async function setupSnapshot() {
  return (await db.query<{ s: any }>("select public.setup_snapshot($1) s", [c]))
    .rows[0].s;
}
async function setupImport(
  dataset: string,
  rows: Record<string, unknown>[],
  preview = false,
  key = randomUUID(),
  job = randomUUID(),
  extra: Record<string, unknown> = {},
) {
  return (
    await db.query<{ s: any }>(
      "select public.setup_import($1,$2,$3::jsonb,$4) s",
      [
        c,
        key,
        JSON.stringify({
          id: job,
          dataset,
          filename: "synthetic.csv",
          rows,
          confirmed: true,
          ...extra,
        }),
        preview,
      ],
    )
  ).rows[0].s;
}
function importProduct(extra: Record<string, unknown> = {}) {
  return {
    id: randomUUID(),
    version: 0,
    active: false,
    sku: "SYN-CSV-" + randomUUID().slice(0, 8),
    name: "Synthetic CSV juice",
    size_ml: 250,
    price: "20.1234",
    wholesale_price: null,
    ...extra,
  };
}
it("validates imports with no saved records, versions, requests or audit side effects", async () => {
  const exportedBefore = (
    await db.query<{ s: any }>("select public.company_export($1) s", [c])
  ).rows[0].s.tables;
  const before = await setupSnapshot(),
    row = importProduct(),
    result = await setupImport("products", [row], true);
  expect(result).toMatchObject({ valid: true, issues: [], records: 1 });
  expect(await setupSnapshot()).toEqual(before);
  const bad = await setupImport(
    "products",
    [row, importProduct({ price: "0" })],
    true,
  );
  expect(bad.valid).toBe(false);
  expect(bad.issues).toHaveLength(1);
  expect(bad.issues[0].record).toBe(2);
  expect(await setupSnapshot()).toEqual(before);
  expect(
    (await db.query<{ s: any }>("select public.company_export($1) s", [c]))
      .rows[0].s.tables,
  ).toEqual(exportedBefore);
  const counts = (
    await db.query<{ n: string }>(
      "select count(*)::text n from public.audit_events where company_id=$1 and action='setup.import'",
      [c],
    )
  ).rows[0];
  expect(counts.n).toBe("0");
});
it("commits a whole import once, rejects changed retry and stale versions, and rolls back a bad batch", async () => {
  const row = importProduct(),
    bad = importProduct({ price: "0" }),
    key = randomUUID(),
    job = randomUUID();
  await rejected(() => setupImport("products", [row, bad]), /Record 2/);
  expect((await setupSnapshot()).sales.products).toHaveLength(1);
  expect((await setupSnapshot()).imports).toHaveLength(0);
  await rejected(
    () => setupImport("products", [row], false, key, job, { confirmed: false }),
    /Confirm/,
  );
  await setupImport("products", [row], false, key, job);
  const retry = await setupImport("products", [row], false, key, job);
  expect(retry.replayed).toBe(true);
  expect((await setupSnapshot()).imports).toHaveLength(1);
  await rejected(
    () => setupImport("products", [{ ...row, price: "21" }], false, key, job),
    /retry key/,
  );
  await setupImport("products", [
    { ...row, version: 1, price: "21.0001", active: true },
  ]);
  await rejected(
    () => setupImport("products", [{ ...row, version: 1, price: "22" }]),
    /Record changed/,
  );
  const current = (await setupSnapshot()).sales.products.find(
    (p: any) => p.id === row.id,
  );
  expect(current).toMatchObject({ version: 2, price: "21.0001", active: true });
  expect(
    (
      await db.query<{ n: number }>(
        "select count(*)::int n from public.journals where company_id=$1",
        [c],
      )
    ).rows[0].n,
  ).toBe(0);
});
it("imports contacts, stock items and grouped recipe inputs through scoped canonical rules", async () => {
  await setupImport("customers", [
    {
      id: randomUUID(),
      version: 0,
      active: true,
      name: "Synthetic import buyer",
      email: "csv@example.invalid",
      phone: "00233",
      address: "Synthetic\naddress",
    },
  ]);
  await setupImport("suppliers", [
    {
      id: randomUUID(),
      version: 0,
      active: true,
      name: "Synthetic import supplier",
      email: "",
      phone: "",
      address: "",
    },
  ]);
  await setupImport("products", [importProduct({ sku: "SYN-CSV-PRODUCT" })]);
  const item = {
    id: randomUUID(),
    version: 0,
    active: true,
    sku: "SYN-CSV-FIN",
    name: "Synthetic imported finished",
    kind: "finished",
    unit: "piece",
    product_sku: "syn-csv-product",
    minimum: "2",
  };
  await setupImport("items", [item]);
  const recipeRow = {
    id: randomUUID(),
    version: 0,
    active: true,
    name: "Synthetic imported recipe",
    output_sku: "syn-csv-fin",
    inputs: [
      { input_sku: "syn-raw", quantity: "0.3" },
      { input_sku: "syn-pack", quantity: "1" },
    ],
  };
  await setupImport("recipes", [recipeRow]);
  const s = await setupSnapshot();
  expect(
    s.operations.recipes.find((r: any) => r.id === recipeRow.id).inputs,
  ).toEqual([
    { item_id: raw, quantity: "0.3" },
    { item_id: pack, quantity: "1" },
  ]);
  const result = await setupImport(
    "recipes",
    [
      {
        ...recipeRow,
        id: randomUUID(),
        name: "Bad link",
        inputs: [{ input_sku: "FOREIGN-SKU", quantity: "1" }],
      },
    ],
    true,
  );
  expect(result.valid).toBe(false);
  expect(result.issues[0].message).toMatch(/not found in this company/);
  await rejected(
    () => setupImport("recipes", [{ ...recipeRow, id: randomUUID() }]),
    /Matching recipe/,
  );
  await rejected(
    () =>
      setupImport("customers", [
        {
          id: randomUUID(),
          version: 0,
          active: true,
          name: "Synthetic import buyer",
          email: "csv@example.invalid",
        },
      ]),
    /Matching name/,
  );
});
it("keeps staff business contacts administrator-only without granting sign-in access", async () => {
  const row = {
    id: randomUUID(),
    version: 0,
    active: true,
    staff_code: "SYN-01",
    name: "Synthetic worker",
    position: "Synthetic operator",
    work_email: "worker@example.invalid",
    work_phone: "00233",
    starts_on: "2026-12-01",
  };
  const before = (await setupSnapshot()).checks.individual_access;
  expect((await setupImport("staff", [row], true)).valid).toBe(true);
  expect((await setupSnapshot()).staff).toHaveLength(0);
  await setupImport("staff", [row]);
  expect((await setupSnapshot()).staff[0]).toMatchObject({
    name: row.name,
    version: 1,
  });
  expect((await setupSnapshot()).checks.individual_access).toBe(before);
  await setupImport("staff", [{ ...row, version: 1, active: false }]);
  expect((await setupSnapshot()).staff[0]).toMatchObject({
    version: 2,
    active: false,
  });
  await rejected(
    () => setupImport("staff", [{ ...row, version: 1 }]),
    /changed/,
  );
  await db.exec(
    `reset role;update public.memberships set role='accountant' where company_id='${c}' and user_id='${production}';`,
  );
  await user(production);
  const limited = await setupSnapshot();
  expect(limited.staff).toEqual([]);
  expect(limited.imports.filter((i: any) => i.dataset === "staff")).toEqual([]);
  await rejected(() => setupImport("staff", [row], true), /Not authorized/);
  await setupImport("products", [importProduct()], true);
  await user(sales);
  await rejected(() => setupSnapshot(), /Not authorized/);
  await rejected(
    () => setupImport("products", [importProduct()]),
    /Not authorized/,
  );
  await user();
  await db.exec("set local role anon");
  await rejected(() => setupSnapshot(), /permission denied/);
  await db.exec("set local role authenticated");
  await rejected(
    () => db.query("select * from public.staff_directory"),
    /permission denied/,
  );
  await rejected(
    () =>
      db.query("select cane_private.setup_row($1,'staff',$2::jsonb)", [
        c,
        JSON.stringify(row),
      ]),
    /permission denied/,
  );
});
it("rejects unsupported actions, duplicate record IDs, oversize batches and foreign updates atomically", async () => {
  const row = importProduct();
  const unsafe = await setupImport(
    "products",
    [{ ...row, action: "post" }],
    true,
  );
  expect(unsafe.valid).toBe(false);
  expect(unsafe.issues[0].message).toMatch(/Unexpected/);
  await rejected(
    () => setupImport("products", [row, { ...row, sku: "SYN-OTHER" }]),
    /only once/,
  );
  await rejected(
    () =>
      setupImport(
        "products",
        Array.from({ length: 201 }, () => importProduct()),
      ),
    /1–200/,
  );
  await rejected(() => setupImport("payroll", [row]), /1–200/);
  await db.exec(
    `reset role;insert into public.products(id,company_id,sku,name,size_ml,price,active) values('${row.id}','${other}','SYN-FOREIGN','Synthetic foreign',250,10,false);`,
  );
  await user();
  const preview = await setupImport("products", [{ ...row, version: 1 }], true);
  expect(preview.valid).toBe(false);
  expect((await setupSnapshot()).sales.products).toHaveLength(1);
});
it("restores staff, import history and replay records without manufacturing access memberships", async () => {
  const row = {
    id: randomUUID(),
    version: 0,
    active: true,
    staff_code: "SYN-R",
    name: "Synthetic restore worker",
    position: "",
    work_email: "",
    work_phone: "",
    starts_on: "",
  };
  await setupImport("staff", [row]);
  const exported = (
    await db.query<{ s: any }>("select public.company_export($1) s", [c])
  ).rows[0].s;
  exported.files = [];
  const { recoveryTarget } = await import("./recovery-fixture"),
    { restoreCompany } = await import("../scripts/recovery-core.mjs");
  const target = await recoveryTarget([admin]);
  try {
    const restored = await restoreCompany(target, exported);
    expect(restored.counts.staff_directory).toBe(1);
    expect(restored.counts.setup_imports).toBe(1);
    expect(restored.counts.setup_requests).toBe(1);
    expect(
      (
        await target.query<{ n: number }>(
          "select count(*)::int n from public.memberships",
        )
      ).rows[0].n,
    ).toBe(0);
  } finally {
    await target.close();
  }
}, 30000);
it("refuses imports that would exceed readable dataset capacity without leaving new rows", async () => {
  await db.exec(
    `reset role;insert into public.products(id,company_id,sku,name,size_ml,price,active) select gen_random_uuid(),'${c}','SYN-CAP-'||n,'Synthetic capacity record',250,1,false from generate_series(1,999) n;`,
  );
  await user();
  await rejected(
    () => setupImport("products", [importProduct()], true),
    /snapshot limit/,
  );
  await rejected(
    () => setupImport("products", [importProduct()]),
    /snapshot limit/,
  );
  const s = await setupSnapshot();
  expect(s.sales.products).toHaveLength(1000);
  expect(s.imports).toHaveLength(0);
}, 30000);
const acceptanceAccountant = id(14);
async function acceptance(
  command: Record<string, unknown>,
  key = randomUUID(),
  tenant = c,
) {
  return (
    await db.query<{ id: string }>(
      "select public.acceptance_command($1,$2,$3::jsonb) id",
      [tenant, key, JSON.stringify(command)],
    )
  ).rows[0].id;
}
async function acceptanceSnapshot(run: string | null = null, tenant = c) {
  return (
    await db.query<{ s: any }>("select public.acceptance_snapshot($1,$2) s", [
      tenant,
      run,
    ])
  ).rows[0].s;
}
async function newAcceptance() {
  const run = randomUUID();
  await acceptance({
    action: "create",
    id: run,
    title: "Synthetic staff pilot",
    build: "synthetic-build-1",
    test_from: "2026-12-24",
  });
  return run;
}
function observed(
  run: string,
  key: string,
  source: string | null = null,
  extra: Record<string, unknown> = {},
) {
  return {
    action: "result",
    id: randomUUID(),
    run_id: run,
    case_key: key,
    outcome: "passed",
    device_kind: "desktop",
    device: "Synthetic desktop browser",
    build: "synthetic-build-1",
    notes:
      "Observed the expected development behavior and verified linked source records.",
    evidence_id: source,
    ...extra,
  };
}
async function acceptanceCycle() {
  await db.exec(
    `reset role;insert into auth.users values('${acceptanceAccountant}');insert into public.memberships values('${c}','${acceptanceAccountant}','accountant');`,
  );
  await user();
  const run = await newAcceptance();
  await cmd({
    action: "opening",
    id: randomUUID(),
    date: "2026-12-24",
    reference: "SYN-UAT-PACK",
    lines: [
      {
        item_id: pack,
        quantity: "20",
        unit_cost: "0.5",
        lot: "SYN-PACK-OPEN",
        expiry: "",
      },
    ],
  });
  const purchase = await cmd({
      action: "purchase",
      id: randomUUID(),
      date: "2026-12-24",
      due_date: "2026-12-31",
      reference: "SYN-UAT-RECEIVE",
      supplier_id: supplier,
      lines: [
        {
          item_id: raw,
          quantity: "10",
          unit_cost: "2",
          lot: "SYN-UAT-RAW",
          expiry: "2099-12-31",
        },
      ],
    }),
    productionId = await make({ expiry: "2099-12-31" });
  await draft();
  await post();
  const receipt = randomUUID();
  await sale({
    action: "receipt",
    id: receipt,
    invoice_id: invoice,
    date: "2026-12-24",
    reference: "SYN-UAT-COLLECT",
    amount: "60",
    method: "bank",
  });
  const s = await snap(),
    lot = s.operations.lots.find((l: any) => l.event_id === productionId).id,
    receiptJournal = s.sales.receipts.find(
      (r: any) => r.id === receipt,
    ).journal_id;
  const line = (
      await db.query<{ id: string }>(
        "select id from public.journal_lines where company_id=$1 and journal_id=$2 and account_id=$3",
        [c, receiptJournal, accounts.bank],
      )
    ).rows[0].id,
    statement = randomUUID();
  await db.query("select public.launch_command($1,$2,$3::jsonb)", [
    c,
    randomUUID(),
    JSON.stringify({
      action: "reconciliation_save",
      id: statement,
      version: 0,
      account_id: accounts.bank,
      reference: "SYN-UAT-STMT",
      starts_on: "2026-12-01",
      ends_on: "2026-12-24",
      opening: "0",
      closing: "60",
      rows: [
        {
          id: "syn-row",
          date: "2026-12-24",
          description: "Synthetic collected payment",
          amount: "60",
          line_id: line,
        },
      ],
    }),
  ]);
  await db.query("select public.launch_command($1,$2,$3::jsonb)", [
    c,
    randomUUID(),
    JSON.stringify({
      action: "reconciliation_finalize",
      id: statement,
      version: 1,
    }),
  ]);
  const original = await cashJournal([
    { account_id: accounts.cash, debit: "5", credit: "0" },
    { account_id: accounts.opening, debit: "0", credit: "5" },
  ]);
  const reversal = (
    await db.query<{ id: string }>(
      "select public.reverse_journal($1,$2,$3,$4,$5) id",
      [
        c,
        original,
        randomUUID(),
        "2026-12-24",
        "Synthetic separate correction",
      ],
    )
  ).rows[0].id;
  const sources: Record<string, string | null> = {
      setup: null,
      receive: purchase,
      produce: productionId,
      stock: lot,
      sell: invoice,
      collect: receipt,
      reconcile: statement,
      reports: null,
      correct: reversal,
      access_sales: null,
      access_production: null,
      access_inventory: null,
    },
    actors: Record<string, string> = {
      administrator: admin,
      accountant: acceptanceAccountant,
      sales,
      inventory,
      production,
    };
  for (const spec of (await acceptanceSnapshot(run)).cases) {
    await user(actors[spec.role]);
    await acceptance(
      observed(run, spec.key, sources[spec.key], {
        device_kind: spec.role === "sales" ? "mobile" : "desktop",
        device:
          spec.role === "sales"
            ? "Synthetic mobile browser"
            : "Synthetic desktop browser",
      }),
    );
  }
  await user();
  return { run, sources, actors };
}
it("starts an acceptance run without financial posting and records the actual tester role", async () => {
  const run = await newAcceptance();
  await user(production);
  await acceptance(observed(run, "produce", null, { outcome: "blocked" }));
  const s = await acceptanceSnapshot(run);
  expect(s.results).toHaveLength(1);
  expect(s.results[0]).toMatchObject({
    tester_id: production,
    tester_role: "production",
    outcome: "blocked",
    attempt: 1,
  });
  expect(Object.keys(s.sources)).not.toContain("receive");
  expect(JSON.stringify(s)).not.toContain("receivables_difference");
  await rejected(
    () => acceptance(observed(run, "receive")),
    /Required staff role/,
  );
  await rejected(
    () => acceptance(observed(run, "produce", null, { tester_id: admin })),
    /Unexpected/,
  );
  await rejected(() => acceptance(observed(run, "produce")), /valid source/);
  await user();
  expect((await snap()).ledger.journals).toHaveLength(0);
});
it("keeps administrator rehearsals separate, appends retries once and closes rejected histories immutably", async () => {
  const run = await newAcceptance(),
    command = observed(run, "access_sales"),
    key = randomUUID();
  await acceptance(command, key);
  await acceptance(command, key);
  expect((await acceptanceSnapshot(run)).results).toHaveLength(1);
  expect((await acceptanceSnapshot(run)).gate.blockers.join(" ")).toMatch(
    /proxy is rehearsal/,
  );
  await rejected(
    () =>
      acceptance(
        {
          ...command,
          notes: "Changed reported observation with the same retry key",
        },
        key,
      ),
    /retry key/,
  );
  await acceptance(observed(run, "access_sales", null, { outcome: "failed" }));
  expect((await acceptanceSnapshot(run)).results).toHaveLength(2);
  await rejected(
    () =>
      acceptance({
        action: "close",
        id: run,
        run_id: run,
        version: 1,
        decision: "accepted",
        notes: "Synthetic review of the complete staff test cycle.",
      }),
    /incomplete/,
  );
  await acceptance({
    action: "close",
    id: run,
    run_id: run,
    version: 1,
    decision: "rejected",
    notes: "Synthetic reviewer rejected an incomplete staff test cycle.",
  });
  await rejected(() => acceptance(observed(run, "access_sales")), /closed/);
  await acceptance(command, key);
  await db.exec("reset role");
  await rejected(
    () =>
      db.query(
        "update public.acceptance_results set outcome=$1 where company_id=$2",
        ["passed", c],
      ),
    /immutable/,
  );
  await user();
});
it("accepts a complete traced cycle only after current staff roles, devices and issue retests pass", async () => {
  const { run } = await acceptanceCycle();
  expect((await acceptanceSnapshot(run)).gate).toMatchObject({
    ready: true,
    covered: 12,
    total: 12,
  });
  const issue = randomUUID();
  await acceptance({
    action: "issue_open",
    id: issue,
    run_id: run,
    case_key: "access_sales",
    title: "Synthetic permission display issue",
    detail: "Synthetic reproduction of the visible permission issue.",
    severity: "major",
  });
  expect((await acceptanceSnapshot(run)).gate.ready).toBe(false);
  await user(acceptanceAccountant);
  await acceptance({
    action: "issue_update",
    id: issue,
    run_id: run,
    version: 1,
    status: "resolved",
    resolution:
      "Synthetic verified correction is ready for the sales worker retest.",
  });
  await user();
  expect((await acceptanceSnapshot(run)).gate.blockers.join(" ")).toMatch(
    /fresh retest/,
  );
  await user(sales);
  await acceptance(
    observed(run, "access_sales", null, {
      device_kind: "mobile",
      device: "Synthetic mobile browser",
    }),
  );
  const limited = await acceptanceSnapshot(run);
  expect(
    limited.results.every((r: any) =>
      ["sell", "collect", "access_sales"].includes(r.case_key),
    ),
  ).toBe(true);
  expect(JSON.stringify(limited)).not.toContain("receivables_difference");
  await user();
  expect((await acceptanceSnapshot(run)).gate.ready).toBe(true);
  await acceptance({
    action: "close",
    id: run,
    run_id: run,
    version: 1,
    decision: "accepted",
    notes:
      "Synthetic administrator reviewed staff evidence and accepted the internal pilot.",
  });
  const closed = await acceptanceSnapshot(run);
  expect(closed.run.state).toBe("accepted");
  expect(closed.run.signoff_checks.controls).toMatchObject({
    valid: true,
    receivables_difference: "0.0000",
    payables_difference: "0.0000",
    stock_difference: "0.0000",
  });
  await rejected(
    () =>
      acceptance({
        action: "issue_update",
        id: issue,
        run_id: run,
        version: 2,
        status: "open",
        resolution: "Synthetic reopen after closure is not allowed.",
      }),
    /closed/,
  );
});
it("blocks stale roles, builds, unrelated payment links and unresolved minor issues without acknowledgement", async () => {
  const { run, sources } = await acceptanceCycle();
  await rejected(
    () =>
      acceptance(
        observed(run, "access_sales", null, { build: "different-build" }),
      ),
    /build changed/,
  );
  await user(sales);
  await rejected(
    () => acceptance(observed(run, "collect", randomUUID())),
    /company receipt/,
  );
  await user();
  await db.exec(
    `reset role;update public.memberships set role='inventory' where company_id='${c}' and user_id='${sales}';`,
  );
  await user();
  expect((await acceptanceSnapshot(run)).gate.ready).toBe(false);
  await db.exec(
    `reset role;update public.memberships set role='sales' where company_id='${c}' and user_id='${sales}';`,
  );
  await user();
  const minor = randomUUID();
  await acceptance({
    action: "issue_open",
    id: minor,
    run_id: run,
    case_key: "stock",
    title: "Synthetic minor label issue",
    detail: "Synthetic display label requires a later cosmetic correction.",
    severity: "minor",
  });
  await rejected(
    () =>
      acceptance({
        action: "close",
        id: run,
        run_id: run,
        version: 1,
        decision: "accepted",
        notes: "Synthetic reviewer accepts the internal staff pilot results.",
      }),
    /acknowledge/,
  );
  const otherInvoice = randomUUID();
  await sale({
    action: "draft",
    id: otherInvoice,
    version: 0,
    customer_id: customer,
    date: "2026-12-24",
    due_date: "2026-12-31",
    lines: [{ product_id: product, quantity: "1" }],
  });
  await sale({ action: "post", id: otherInvoice, version: 1 });
  const receipt = randomUUID();
  await sale({
    action: "receipt",
    id: receipt,
    invoice_id: otherInvoice,
    date: "2026-12-24",
    reference: "SYN-UNRELATED-RECEIPT",
    amount: "20",
    method: "cash",
  });
  await user(sales);
  await acceptance(
    observed(run, "collect", receipt, {
      device_kind: "mobile",
      device: "Synthetic mobile browser",
    }),
  );
  await user();
  expect((await acceptanceSnapshot(run)).gate.blockers.join(" ")).toMatch(
    /receipt must belong/,
  );
  expect(sources.collect).not.toBe(receipt);
});
it("requires actual mobile coverage, rechecks corrected sources and allows acknowledged minor issues", async () => {
  const { run, sources } = await acceptanceCycle();
  await user(sales);
  for (const key of ["sell", "collect", "access_sales"]) {
    await acceptance(observed(run, key, sources[key] ?? null));
  }
  await user();
  expect((await acceptanceSnapshot(run)).gate.blockers.join(" ")).toMatch(
    /desktop and one mobile/,
  );
  await user(sales);
  await acceptance(
    observed(run, "access_sales", null, {
      device_kind: "mobile",
      device: "Synthetic phone browser",
    }),
  );
  await user();
  expect((await acceptanceSnapshot(run)).gate.ready).toBe(true);
  await acceptance({
    action: "issue_open",
    id: randomUUID(),
    run_id: run,
    case_key: "stock",
    title: "Synthetic cosmetic issue",
    detail: "Synthetic cosmetic label with no integrity impact.",
    severity: "minor",
  });
  await acceptance({
    action: "close",
    id: run,
    run_id: run,
    version: 1,
    decision: "accepted",
    notes: "Synthetic reviewer checked all required role results.",
    minor_note: "Synthetic cosmetic issue acknowledged for later correction.",
  });
  const historical = (await acceptanceSnapshot(run)).run.signoff_checks;
  await sale({
    action: "reverse_receipt",
    id: sources.collect,
    date: "2026-12-24",
    reason: "Synthetic correction after historical acceptance.",
  });
  const after = await acceptanceSnapshot(run);
  expect(after.gate.ready).toBe(false);
  expect(after.run.state).toBe("accepted");
  expect(after.run.signoff_checks).toEqual(historical);
});
it("denies foreign and anonymous acceptance access and restores the immutable acceptance evidence", async () => {
  const { run } = await acceptanceCycle();
  await rejected(() => acceptanceSnapshot(run, other), /Not authorized/);
  await rejected(
    () => acceptanceSnapshot(randomUUID()),
    /Company acceptance run/,
  );
  await user(sales);
  await rejected(
    () =>
      acceptance({
        action: "create",
        id: randomUUID(),
        title: "Bad role",
        build: "synthetic",
        test_from: "2026-12-24",
      }),
    /Administrator/,
  );
  await rejected(
    () => db.query("select cane_private.acceptance_gate($1,$2)", [c, run]),
    /permission denied/,
  );
  await user();
  await db.exec("set local role anon");
  await rejected(() => acceptanceSnapshot(run), /permission denied/);
  await db.exec("set local role authenticated");
  await rejected(
    () => db.query("select * from public.acceptance_results"),
    /permission denied/,
  );
  await acceptance({
    action: "close",
    id: run,
    run_id: run,
    version: 1,
    decision: "accepted",
    notes: "Synthetic administrator accepts the recorded complete staff pilot.",
  });
  const exported = (
    await db.query<{ s: any }>("select public.company_export($1) s", [c])
  ).rows[0].s;
  exported.files = [];
  const { recoveryTarget } = await import("./recovery-fixture"),
    { restoreCompany } = await import("../scripts/recovery-core.mjs");
  const target = await recoveryTarget([
    admin,
    production,
    inventory,
    sales,
    acceptanceAccountant,
  ]);
  try {
    const restored = await restoreCompany(target, exported);
    expect(restored.counts.acceptance_runs).toBe(1);
    expect(restored.counts.acceptance_results).toBe(12);
    expect(restored.counts.acceptance_requests).toBe(14);
    expect(restored.inventoryReconciled).toBe(true);
  } finally {
    await target.close();
  }
}, 30000);
async function storage(
  command: Record<string, unknown>,
  key = randomUUID(),
  tenant = c,
) {
  return (
    await db.query<{ id: string }>(
      "select public.location_command($1,$2,$3::jsonb) id",
      [tenant, key, JSON.stringify(command)],
    )
  ).rows[0].id;
}
async function storageState() {
  return (
    await db.query<{ s: any }>("select public.location_snapshot($1) s", [c])
  ).rows[0].s;
}
async function location(code = "SYN-STORE") {
  const location = randomUUID();
  await storage({
    action: "location",
    id: location,
    version: 0,
    code,
    name: "Synthetic " + code,
    active: true,
  });
  return location;
}
async function move(
  lot: any,
  target: string | null,
  quantity = "2",
  overrides: Record<string, unknown> = {},
) {
  const command = {
    action: "transfer",
    id: randomUUID(),
    date: "2026-12-24",
    reference: "Synthetic transfer " + randomUUID(),
    lot_id: lot.id,
    expected_remaining: lot.remaining,
    source_location_id: lot.location_id ?? null,
    location_id: target,
    quantity,
    destination_code: "MOVE-" + randomUUID(),
    reason: "Synthetic physically verified transfer",
    confirmed: true,
    ...overrides,
  };
  await storage(command);
  return command;
}

it("moves partial lots with exact cost conservation, no journal, immutable provenance and safe retry", async () => {
  await opening();
  const target = await location();
  const before = await storageState();
  const source = before.lots.find((l: any) => l.item_id === raw);
  const journals = (await db.query("select count(*) n from public.journals"))
    .rows[0].n;
  const command = {
    action: "transfer",
    id: randomUUID(),
    date: "2026-12-24",
    reference: "SYN-EXACT-TRANSFER",
    lot_id: source.id,
    expected_remaining: source.remaining,
    source_location_id: null,
    location_id: target,
    quantity: "3.25",
    destination_code: "SYN-MOVED-RAW",
    reason: "Synthetic physical move",
    confirmed: true,
  };
  const key = randomUUID();
  await user(inventory);
  await storage(command, key);
  await storage(command, key);
  await rejected(
    () => storage({ ...command, quantity: "4" }, key),
    /retry key conflicts/,
  );
  const state = await storageState();
  const moved = state.lots.find((l: any) => l.code === "SYN-MOVED-RAW");
  expect(moved).toMatchObject({
    location_id: target,
    source_lot_id: source.id,
    quantity: "3.2500",
    remaining: "3.2500",
    value: null,
    remaining_value: null,
    expires_on: source.expires_on,
    received_on: source.received_on,
  });
  expect(JSON.stringify(state.transfers)).not.toContain('"cost"');
  expect(state.transfers[0].journal_id).toBeNull();
  await user();
  const finance = await storageState();
  expect(finance.lots.find((l: any) => l.id === moved.id).remaining_value).toBe(
    "6.5000",
  );
  const { units: stockUnits } =
    await import("../src/features/accounting/ledger");
  expect(
    finance.lots.reduce(
      (n: bigint, l: any) => n + stockUnits(l.remaining_value),
      0n,
    ),
  ).toBe(900000n);
  expect(
    (await db.query("select count(*) n from public.journals")).rows[0].n,
  ).toBe(journals);
  await db.exec("reset role");
  await rejected(
    () =>
      db.query("update public.operation_events set reference=$1 where id=$2", [
        "tampered",
        command.id,
      ]),
    /immutable/,
  );
  await user();
  await rejected(
    () =>
      cmd({
        action: "reverse",
        id: randomUUID(),
        event_id: command.id,
        date: "2026-12-24",
        reason: "Synthetic invalid generic reverse",
        reference: "Synthetic blocked generic reversal",
      }),
    /linked.*transfer/,
  );
});
it("scopes production and invoice consumption to one location without falling back across stores", async () => {
  await opening();
  const store = await location();
  let state = await storageState();
  await move(
    state.lots.find((l: any) => l.item_id === raw),
    store,
    "1",
  );
  state = await storageState();
  await move(
    state.lots.find((l: any) => l.item_id === pack),
    store,
    "4",
  );
  await rejected(
    () =>
      make({
        location_id: store,
        output_quantity: "8",
        inputs: [
          { item_id: raw, quantity: "2" },
          { item_id: pack, quantity: "8" },
        ],
      }),
    /Insufficient unexpired stock/,
  );
  await user(production);
  await make({ location_id: store });
  await user();
  state = await storageState();
  const output = state.lots.find((l: any) => l.item_id === finished);
  expect(output.location_id).toBe(store);
  await draft();
  await rejected(() => post(), /Insufficient unexpired stock/);
  await sale({ action: "post", id: invoice, version: 1, location_id: store });
  const business = await businessParsed();
  expect(
    business.operations.events.find((e) => e.kind === "sale")?.detail
      .location_id,
  ).toBe(store);
  expect(
    business.operations.lots.find((l) => l.id === output.id)?.remaining,
  ).toBe("1.0000");
});
it("blocks downstream transfer correction and restores original lots with dated nonfinancial history", async () => {
  await opening();
  const a = await location(),
    b = await location("SYN-SECOND");
  let state = await storageState();
  const source = state.lots.find((l: any) => l.item_id === raw);
  const first = await move(source, a, "3");
  state = await storageState();
  const destination = state.lots.find((l: any) => l.event_id === first.id);
  const second = await move(destination, b, "1");
  const correction = {
    action: "reverse_transfer",
    id: first.id,
    event_id: first.id,
    date: "2026-12-25",
    reason: "Synthetic correction",
    confirmed: true,
  };
  await rejected(() => storage(correction), /downstream/);
  await storage({ ...correction, id: second.id, event_id: second.id });
  await storage(correction);
  state = await storageState();
  expect(state.lots.find((l: any) => l.id === source.id).remaining).toBe(
    "20.0000",
  );
  expect(state.transfers.find((e: any) => e.id === first.id)).toMatchObject({
    transfer_reversed_on: "2026-12-25",
    journal_id: null,
    reversal_id: null,
  });
  const { reportAt } = await import("../src/features/operations/reports");
  const business = await businessParsed();
  const before = reportAt(business, "2026-12-01", "2026-12-24");
  const after = reportAt(business, "2026-12-01", "2026-12-25");
  expect(
    before.snapshot.operations.lots.find((l: any) => l.id === source.id)
      ?.remaining,
  ).toBe("17.0000");
  expect(
    after.snapshot.operations.lots.find((l: any) => l.id === source.id)
      ?.remaining,
  ).toBe("20.0000");
  await rejected(
    () =>
      move(
        state.lots.find((l: any) => l.id === source.id),
        a,
        "1",
        { date: "2026-12-24" },
      ),
    /latest stock movement/,
  );
});
it("validates location ownership, quantities, stale sources, periods, deactivation and permission boundaries", async () => {
  await opening();
  const store = await location();
  let state = await storageState();
  const source = state.lots.find((l: any) => l.item_id === pack);
  await rejected(() => move(source, store, "0.5"), /Pieces must be whole/);
  await rejected(() => move(source, null), /different destination/);
  await rejected(() => move(source, randomUUID()), /active company storage/);
  await rejected(
    () => move(source, store, "1", { source_location_id: store }),
    /Source location changed/,
  );
  await move(source, store, "2");
  await rejected(() => move(source, store, "1"), /quantity changed/);
  await rejected(
    () =>
      storage({
        action: "location",
        id: store,
        version: 1,
        code: "SYN-STORE",
        name: "Synthetic inactive",
        active: false,
      }),
    /remaining stock/,
  );
  await user(inventory);
  await rejected(() => location("SYN-NOPE"), /Administrator/);
  await user(production);
  await rejected(() => storageState(), /Inventory or finance/);
  await rejected(() => move(source, store), /Inventory or finance/);
  await user(sales);
  expect(
    (await db.query<{ s: any }>("select public.location_choices($1) s", [c]))
      .rows[0].s,
  ).toHaveLength(1);
  await rejected(() => storageState(), /Inventory or finance/);
  await user();
  await rejected(
    () =>
      storage(
        {
          action: "location",
          id: randomUUID(),
          version: 0,
          code: "SYN-OTHER",
          name: "Synthetic other",
          active: true,
        },
        randomUUID(),
        other,
      ),
    /Inventory or finance/,
  );
  await db.exec("set local role anon");
  await rejected(() => storageState(), /permission denied/);
  await user();
  await db.exec("reset role");
  await db.exec(
    `update public.fiscal_periods set locked=true where company_id='${c}'`,
  );
  await user();
  state = await storageState();
  await rejected(
    () =>
      move(
        state.lots.find((l: any) => l.item_id === raw),
        store,
      ),
    /open fiscal period/,
  );
});
it("transfers zero-cost and expired stock without inventing cost or extending expiry", async () => {
  await opening();
  const store = await location();
  const state = await storageState();
  const source = state.lots.find((l: any) => l.item_id === raw);
  await db.exec("reset role");
  await db.query(
    "update public.stock_lots set value=0,remaining_value=0,expires_on=$1 where id=$2",
    ["2026-12-24", source.id],
  );
  await user();
  const first = await move({ ...source, remaining: "20.0000" }, store, "20", {
    date: "2026-12-25",
  });
  const after = await storageState();
  const moved = after.lots.find((l: any) => l.event_id === first.id);
  expect(moved).toMatchObject({
    value: "0.0000",
    remaining_value: "0.0000",
    expires_on: "2026-12-24",
  });
  await rejected(
    () => make({ date: "2026-12-25", location_id: store }),
    /Insufficient unexpired stock/,
  );
});
it("restores location lots and nonfinancial corrections with unchanged inventory controls", async () => {
  await opening();
  const store = await location();
  const state = await storageState();
  const source = state.lots.find((l: any) => l.item_id === raw);
  const first = await move(source, store, "2");
  await storage({
    action: "reverse_transfer",
    id: first.id,
    event_id: first.id,
    date: "2026-12-25",
    reason: "Synthetic recovery correction",
    confirmed: true,
  });
  const backup = (
    await db.query<{ s: any }>("select public.company_export($1) s", [c])
  ).rows[0].s;
  backup.files = [];
  expect(backup.tables.stock_locations).toHaveLength(1);
  expect(backup.tables.location_requests).toHaveLength(3);
  const { recoveryTarget } = await import("./recovery-fixture");
  const { restoreCompany } = await import("../scripts/recovery-core.mjs");
  const target = await recoveryTarget([admin]);
  try {
    const result = await restoreCompany(target, backup);
    expect(result.inventoryReconciled).toBe(true);
    expect(result.stockValue).toBe("90.0000");
    expect(
      (
        await target.query(
          "select transfer_reversed_on::text d from public.operation_events where kind='transfer'",
        )
      ).rows[0].d,
    ).toBe("2026-12-25");
  } finally {
    await target.close();
  }
}, 30000);
it("keeps returned and independently counted found stock in the reviewed physical location", async () => {
  await returnFixture();
  const store = await location();
  const ret = returnPayload({ location_id: store });
  await returned(ret);
  let state = await storageState();
  const returnEvent = (await snap()).sales.returns[0].event_id;
  const returnedLot = state.lots.find((l: any) => l.event_id === returnEvent);
  expect(returnedLot.location_id).toBe(store);
  expect(returnedLot.source_lot_id).not.toBeNull();
  await countCommand({
    action: "settings",
    id: c,
    variance_account: accounts.waste,
  });
  await user(inventory);
  const rid = randomUUID();
  await countCommand({
    action: "save",
    id: rid,
    version: 0,
    date: "2026-12-24",
    reference: "SYN-LOC-COUNT",
    notes: "Synthetic found stock in same store",
    lines: [{ lot_id: returnedLot.id, expected_remaining: "1", counted: "2" }],
  });
  await countCommand({ action: "submit", id: rid, version: 1 });
  await user();
  await countCommand({
    action: "approve",
    id: rid,
    version: 2,
    gain_costs: [{ lot_id: returnedLot.id, unit_cost: "1" }],
    reason: "Synthetic independently reviewed gain",
    confirmed: true,
  });
  const count = (await countSnapshot()).counts[0];
  state = await storageState();
  expect(
    state.lots.find((l: any) => l.event_id === count.event_id),
  ).toMatchObject({ location_id: store, source_lot_id: returnedLot.id });
});
it("carries receipt location through purchase order conversion and selected stock location through POS checkout", async () => {
  await currentPeriod();
  const store = await location();
  const d = planDraft("purchase_order", {
    party_id: supplier,
    lines: [{ item_id: raw, quantity: "2", unit_cost: "2" }],
  });
  await plan(d);
  await plan({ action: "issue", id: d.id, kind: d.kind, version: 1 });
  const receipt = randomUUID();
  await plan({
    action: "convert",
    kind: d.kind,
    id: d.id,
    version: 2,
    result_id: receipt,
    date: "2026-12-24",
    due_date: "2026-12-31",
    reference: "SYN-LOC-PO",
    location_id: store,
    notes: "Synthetic reviewed location",
    lines: [
      {
        item_id: raw,
        quantity: "2",
        unit_cost: "2",
        lot: "SYN-LOC-PO-LOT",
        expiry: "2026-12-31",
      },
    ],
  });
  let state = await storageState();
  expect(state.lots.find((l: any) => l.event_id === receipt).location_id).toBe(
    store,
  );
  await opening();
  await make();
  state = await storageState();
  await move(
    state.lots.find((l: any) => l.item_id === finished),
    store,
    "4",
  );
  await user(sales);
  const command = checkout({ location_id: store });
  await flow(command);
  await user();
  const s = await snap();
  expect(
    s.operations.events.find(
      (e: any) => e.kind === "sale" && e.document_id === command.invoice_id,
    ).detail.location_id,
  ).toBe(store);
  expect(s.sales.checkouts).toHaveLength(1);
});
async function measurement(
  command: Record<string, unknown>,
  key = randomUUID(),
  tenant = c,
) {
  return (
    await db.query<{ id: string }>(
      "select public.measurement_command($1,$2,$3::jsonb) id",
      [tenant, key, JSON.stringify(command)],
    )
  ).rows[0].id;
}
async function measurementState() {
  return (
    await db.query<{ s: any }>("select public.measurement_snapshot($1) s", [c])
  ).rows[0].s;
}
const measurementPayload = (
  batch: string,
  extra: Record<string, unknown> = {},
) => ({
  action: "record",
  id: randomUUID(),
  batch_id: batch,
  version: 0,
  cane_item_ids: [raw],
  extracted_litres: "0.5",
  started_at: "2026-12-24T08:00:00Z",
  ended_at: "2026-12-24T08:30:00Z",
  reason: "Synthetic physical whole-batch measurement",
  confirmed: true,
  ...extra,
});
it("records measured cane yield and time without financial effects, appends revisions/withdrawal and replays exactly", async () => {
  await opening();
  const batch = await make();
  const before = await snap();
  await user(production);
  const command = measurementPayload(batch),
    key = randomUUID();
  await measurement(command, key);
  await measurement(command, key);
  await rejected(
    () => measurement({ ...command, extracted_litres: "0.6" }, key),
    /retry key conflicts/,
  );
  let state = await measurementState();
  expect(state.measurements).toHaveLength(1);
  expect(state.measurements[0]).toMatchObject({
    cane_kg: "1.0000",
    extracted_litres: "0.5000",
    duration_seconds: 1800,
    version: 1,
    state: "recorded",
    recorded_by: production,
  });
  expect(JSON.stringify(state)).not.toMatch(
    /remaining_value|unit_cost|"amount"|journal_id/,
  );
  expect(state.batches[0].inputs[0].quantity).toBe("1");
  await rejected(
    () => measurement(measurementPayload(batch)),
    /Measurement changed/,
  );
  await measurement(
    measurementPayload(batch, {
      version: 1,
      extracted_litres: "0.6",
      reason: "Synthetic corrected measuring vessel reading",
    }),
  );
  state = await measurementState();
  expect(state.measurements.map((m: any) => m.version)).toEqual([2, 1]);
  expect(state.measurements[0].previous_id).toBe(command.id);
  await measurement({
    action: "withdraw",
    id: randomUUID(),
    batch_id: batch,
    version: 2,
    reason: "Synthetic invalid physical reading withdrawn",
    confirmed: true,
  });
  state = await measurementState();
  expect(state.measurements[0].state).toBe("withdrawn");
  await rejected(
    () =>
      measurement({
        action: "withdraw",
        id: randomUUID(),
        batch_id: batch,
        version: 3,
        reason: "Synthetic duplicate withdrawal",
        confirmed: true,
      }),
    /recorded measurement is required/,
  );
  await user();
  const after = await snap();
  expect(after.ledger.journals).toEqual(before.ledger.journals);
  expect(after.operations.lots).toEqual(before.operations.lots);
  await db.exec("reset role");
  await rejected(
    () =>
      db.query(
        "update public.production_measurements set reason=$1 where id=$2",
        ["Synthetic tamper", command.id],
      ),
    /immutable/,
  );
  await rejected(
    () =>
      db.query("delete from public.production_measurements where id=$1", [
        command.id,
      ]),
    /immutable/,
  );
});
it("rejects invented weights, non-cane units, unrelated/duplicate inputs, invalid measurements and unsupported times atomically", async () => {
  await opening();
  const batch = await make();
  const valid = measurementPayload(batch);
  for (const [extra, pattern] of [
    [{ cane_kg: "900" }, /Unexpected measurement field/],
    [{ cane_item_ids: [pack] }, /raw materials measured in kg/],
    [{ cane_item_ids: [randomUUID()] }, /raw materials/],
    [{ cane_item_ids: [raw, raw] }, /each cane input once/],
    [{ cane_item_ids: [] }, /1–20/],
    [{ extracted_litres: "0" }, /positive/],
    [{ extracted_litres: 0.5 }, /exact decimal string/],
    [{ extracted_litres: "0.12345" }, /exact decimal string/],
    [{ started_at: "2026-12-23T08:00:00Z" }, /batch date/],
    [{ ended_at: "2026-12-24T08:00:00Z" }, /finish after/],
    [{ ended_at: "2026-12-25T08:00:01Z" }, /within 24 hours/],
    [{ started_at: "2026-12-24T08:00:00+00:00" }, /actual UTC/],
    [{ confirmed: false }, /Confirm the selected cane/],
  ] as [Record<string, unknown>, RegExp][]) {
    await rejected(() => measurement({ ...valid, ...extra }), pattern);
  }
  const unused = randomUUID();
  await cmd({
    action: "item",
    id: unused,
    version: 0,
    sku: "SYN-UNUSED-CANE",
    name: "Synthetic unused cane",
    kind: "raw",
    unit: "kg",
    minimum: "0",
    active: true,
  });
  await rejected(
    () => measurement({ ...valid, cane_item_ids: [unused] }),
    /absent from actual batch consumption/,
  );
  expect((await measurementState()).measurements).toHaveLength(0);
});
it("enforces measurement roles, tenant scope, anonymous/direct-write denial and the development lock", async () => {
  await opening();
  const batch = await make();
  const cmd = measurementPayload(batch);
  await user(inventory);
  await rejected(() => measurementState(), /Production or finance/);
  await rejected(() => measurement(cmd), /Production or finance/);
  await user(sales);
  await rejected(() => measurement(cmd), /Production or finance/);
  await user(production);
  await rejected(
    () => measurement(cmd, randomUUID(), other),
    /Production or finance/,
  );
  await rejected(
    () => db.query("select * from public.production_measurements"),
    /permission denied/,
  );
  await rejected(
    () => db.query("select * from cane_private.measurement_requests"),
    /permission denied/,
  );
  await db.exec("set local role anon");
  await rejected(() => measurementState(), /permission denied/);
  await user();
  await db.exec("reset role");
  await db.query("update public.companies set environment=$1 where id=$2", [
    "production",
    c,
  ]);
  await user();
  await rejected(() => measurement(cmd), /development-only/);
});
it("retains measurement facts when its batch is reversed and excludes reversed sources by report end", async () => {
  await opening();
  const batch = await make();
  await measurement(measurementPayload(batch));
  await cmd({
    action: "reverse",
    id: randomUUID(),
    event_id: batch,
    date: "2026-12-25",
    reference: "SYN-MEASUREMENT-REV",
    reason: "Synthetic controlled batch correction",
  });
  const state = await measurementState();
  expect(state.batches[0]).toMatchObject({
    reversed: true,
    reversed_on: "2026-12-25",
  });
  await rejected(
    () => measurement(measurementPayload(batch, { version: 1 })),
    /reversed batch/,
  );
  const { measuredRuns } =
    await import("../src/features/operations/measurements");
  expect(measuredRuns(state, "2026-12-01", "2026-12-24").rows).toHaveLength(1);
  expect(measuredRuns(state, "2026-12-01", "2026-12-25").rows).toHaveLength(0);
  await measurement({
    action: "withdraw",
    id: randomUUID(),
    batch_id: batch,
    version: 1,
    reason: "Synthetic annotation withdrawal after batch correction",
    confirmed: true,
  });
  expect((await measurementState()).measurements).toHaveLength(2);
});
it("restores append-only physical measurement revisions and exact replay with unchanged stock/ledger controls", async () => {
  await opening();
  const batch = await make();
  await user(production);
  await measurement(measurementPayload(batch));
  await measurement(
    measurementPayload(batch, { version: 1, extracted_litres: "0.6" }),
  );
  await user();
  const backup = (
    await db.query<{ s: any }>("select public.company_export($1) s", [c])
  ).rows[0].s;
  backup.files = [];
  expect(backup.tables.production_measurements).toHaveLength(2);
  expect(backup.tables.measurement_requests).toHaveLength(2);
  const { recoveryTarget } = await import("./recovery-fixture");
  const { restoreCompany } = await import("../scripts/recovery-core.mjs");
  const target = await recoveryTarget([admin, production]);
  try {
    const result = await restoreCompany(target, backup);
    expect(result.inventoryReconciled).toBe(true);
    expect(result.stockValue).toBe("90.0000");
    expect(
      (
        await target.query(
          "select extracted_litres::text value from public.production_measurements order by version desc",
        )
      ).rows[0].value,
    ).toBe("0.6000");
  } finally {
    await target.close();
  }
}, 30000);
it("rejects future physical run completion without saving a reading", async () => {
  await currentPeriod();
  await opening();
  const batch = await make({ date: actualToday(), expiry: "2099-12-31" });
  const tomorrow = new Date(Date.parse(actualToday()) + 86400000)
    .toISOString()
    .slice(0, 10);
  await rejected(
    () =>
      measurement(
        measurementPayload(batch, {
          started_at: actualToday() + "T00:00:00Z",
          ended_at: tomorrow + "T00:00:00Z",
        }),
      ),
    /not in the future/,
  );
  expect((await measurementState()).measurements).toHaveLength(0);
});
it("keeps withdrawal available when new measurement history reaches its supported capacity", async () => {
  await opening();
  const batch = await make();
  const first = measurementPayload(batch);
  await measurement(first);
  await db.exec("reset role");
  await db.query(
    `insert into public.production_measurements(id,company_id,batch_id,version,previous_id,state,batch_reference,batch_date,cane_inputs,cane_kg,extracted_litres,started_at,ended_at,duration_seconds,reason,recorded_by) select gen_random_uuid(),company_id,batch_id,n,id,state,batch_reference,batch_date,cane_inputs,cane_kg,extracted_litres,started_at,ended_at,duration_seconds,reason,recorded_by from public.production_measurements cross join generate_series(2,4000) n where id=$1`,
    [first.id],
  );
  await user();
  await rejected(
    () => measurement(measurementPayload(batch, { version: 4000 })),
    /history capacity/,
  );
  await measurement({
    action: "withdraw",
    id: randomUUID(),
    batch_id: batch,
    version: 4000,
    reason: "Synthetic safety withdrawal at capacity",
    confirmed: true,
  });
  await db.exec("reset role");
  expect(
    (
      await db.query(
        "select state from public.production_measurements order by version desc limit 1",
      )
    ).rows[0].state,
  ).toBe("withdrawn");
});
async function wip(
  command: Record<string, unknown>,
  key = randomUUID(),
  tenant = c,
) {
  return (
    await db.query<{ id: string }>(
      "select public.wip_command($1,$2,$3::jsonb) id",
      [
        tenant,
        key,
        JSON.stringify({
          reason: "Synthetic reviewed WIP facts",
          confirmed: true,
          ...command,
        }),
      ],
    )
  ).rows[0].id;
}
async function wipState() {
  return (await db.query<{ s: any }>("select public.wip_snapshot($1) s", [c]))
    .rows[0].s;
}
async function wipSetup() {
  await db.exec("reset role");
  await db.query(
    "insert into public.accounts(id,company_id,code,name,kind) values($1,$2,$3,$4,$5)",
    [id(113), c, "1199", "Synthetic WIP", "Asset"],
  );
  await user();
  await wip({ action: "configure", id: c, version: 0, wip_account: id(113) });
}
const startWip = (extra: Record<string, unknown> = {}) => ({
  action: "start",
  id: randomUUID(),
  version: 0,
  date: "2026-12-24",
  reference: "SYN-WIP-" + randomUUID(),
  recipe_id: recipe,
  recipe_version: 1,
  planned_quantity: "4",
  location_id: null,
  inputs: [
    { item_id: raw, quantity: "1" },
    { item_id: pack, quantity: "4" },
  ],
  ...extra,
});
async function wipExpense(amount = "9") {
  const expense = randomUUID();
  await cmd({
    action: "expense",
    id: expense,
    date: "2026-12-24",
    due_date: "2026-12-31",
    reference: "SYN-WIP-EXP-" + expense,
    supplier_id: supplier,
    expense_account: accounts.expense,
    amount,
    notes: "Synthetic recorded labour cost",
  });
  const pool = randomUUID();
  await wip({
    action: "pool",
    id: pool,
    expense_id: expense,
    category: "labour",
    total_minutes: "90",
  });
  return { expense, pool };
}
it("carries actual materials and minute-driven labour through WIP, finished stock, COGS and controlled full correction", async () => {
  await wipSetup();
  await opening();
  const { expense, pool } = await wipExpense();
  const start = startWip();
  const key = randomUUID();
  await wip(start, key);
  await wip(start, key);
  let s = await wipState();
  expect(s.control).toMatchObject({
    expected: "4.0000",
    ledger: "4.0000",
    difference: "0.0000",
  });
  const alloc = await wip({
    action: "allocate",
    id: start.id,
    version: 1,
    pool_id: pool,
    minutes: "30",
    date: "2026-12-24",
  });
  s = await wipState();
  expect(s.jobs[0].cost).toBe("7.0000");
  expect(s.pools[0]).toMatchObject({ used_minutes: 30, allocated: "3.0000" });
  await rejected(
    () =>
      cmd({
        action: "reverse",
        id: randomUUID(),
        event_id: expense,
        date: "2026-12-24",
        reference: "SYN-EXP-REV",
        reason: "Synthetic correction",
      }),
    /allocations/,
  );
  await user(production);
  await wip({
    action: "finish",
    id: start.id,
    version: 2,
    date: "2026-12-24",
    reference: "SYN-WIP-FINISHED",
    output_quantity: "4",
    lot: "SYN-WIP-OUTPUT",
    expiry: "2026-12-31",
  });
  s = await wipState();
  expect(s.control).toBeNull();
  expect(s.jobs[0].cost).toBeNull();
  expect(s.pools).toHaveLength(0);
  await user();
  s = await wipState();
  expect(s.control.difference).toBe("0.0000");
  expect(s.control.ledger).toBe("0.0000");
  const finish = s.jobs[0].completion_event_id;
  await draft();
  await post();
  await rejected(
    () =>
      wip({ action: "reopen", id: start.id, version: 3, date: "2026-12-25" }),
    /downstream/,
  );
  await rejected(
    () =>
      cmd({
        action: "reverse",
        id: randomUUID(),
        event_id: finish,
        date: "2026-12-25",
        reference: "SYN-GENERIC-WIP",
        reason: "Synthetic incorrect shortcut",
      }),
    /linked WIP/,
  );
  const { reportAt } = await import("../src/features/operations/reports");
  let b = await businessParsed();
  expect(
    reportAt(b, "2026-12-01", "2026-12-24").snapshot.operations.lots.find(
      (l) => l.code === "SYN-RAW-LOT",
    )?.remaining,
  ).toBe("19.0000");
  expect(b.operations.events.find((e) => e.kind === "sale")?.amount).toBe(
    "5.2500",
  );
  await sale({
    action: "cancel",
    id: invoice,
    date: "2026-12-25",
    reason: "Synthetic downstream correction",
  });
  await wip({ action: "reopen", id: start.id, version: 3, date: "2026-12-25" });
  expect((await wipState()).control.ledger).toBe("7.0000");
  await rejected(
    () =>
      wip({ action: "cancel", id: start.id, version: 4, date: "2026-12-25" }),
    /Correct all WIP allocations/,
  );
  await wip({
    action: "reverse_allocation",
    id: start.id,
    version: 4,
    date: "2026-12-25",
    allocation_id: alloc,
  });
  await wip({ action: "cancel", id: start.id, version: 5, date: "2026-12-25" });
  s = await wipState();
  expect(s.control).toMatchObject({
    expected: "0.0000",
    ledger: "0.0000",
    difference: "0.0000",
  });
  b = await businessParsed();
  const { summarize } = await import("../src/features/operations/model");
  expect(summarize(b).stockValue).toBe(900000n);
  expect(summarize(b).stockLedger).toBe(900000n);
  expect(
    reportAt(b, "2026-12-01", "2026-12-24").snapshot.operations.lots.find(
      (l) => l.code === "SYN-RAW-LOT",
    )?.remaining,
  ).toBe("19.0000");
});
it("allocates cumulative rounding remainders exactly, caps minutes and corrects latest pool use first", async () => {
  await wipSetup();
  await opening();
  const exp = randomUUID();
  await cmd({
    action: "expense",
    id: exp,
    date: "2026-12-24",
    due_date: "2026-12-31",
    reference: "SYN-ROUND-EXP",
    supplier_id: supplier,
    expense_account: accounts.expense,
    amount: "1",
  });
  const pool = randomUUID();
  await wip({
    action: "pool",
    id: pool,
    expense_id: exp,
    category: "labour",
    total_minutes: "3",
  });
  const start = startWip();
  await wip(start);
  const a = await wip({
    action: "allocate",
    id: start.id,
    version: 1,
    date: "2026-12-24",
    pool_id: pool,
    minutes: "1",
  });
  await wip({
    action: "allocate",
    id: start.id,
    version: 2,
    date: "2026-12-24",
    pool_id: pool,
    minutes: "1",
  });
  const last = await wip({
    action: "allocate",
    id: start.id,
    version: 3,
    date: "2026-12-24",
    pool_id: pool,
    minutes: "1",
  });
  const s = await wipState();
  expect(s.allocations.map((a: any) => a.amount).sort()).toEqual([
    "0.3333",
    "0.3333",
    "0.3334",
  ]);
  expect(s.pools[0].allocated).toBe("1.0000");
  await rejected(
    () =>
      wip({
        action: "allocate",
        id: start.id,
        version: 4,
        date: "2026-12-24",
        pool_id: pool,
        minutes: "1",
      }),
    /remaining reviewed minutes/,
  );
  await rejected(
    () =>
      wip({
        action: "reverse_allocation",
        id: start.id,
        version: 4,
        date: "2026-12-24",
        allocation_id: a,
      }),
    /latest active allocation/,
  );
  await wip({
    action: "reverse_allocation",
    id: start.id,
    version: 4,
    date: "2026-12-24",
    allocation_id: last,
  });
  expect((await wipState()).pools[0].allocated).toBe("0.6667");
});
it("blocks stale/foreign/nonfinance WIP commands, closed periods, fabricated costs and stock insufficiency atomically", async () => {
  await wipSetup();
  await opening();
  const start = startWip();
  await rejected(
    () =>
      wip({
        ...start,
        inputs: [
          { item_id: raw, quantity: "900" },
          { item_id: pack, quantity: "4" },
        ],
      }),
    /Insufficient/,
  );
  await rejected(() => wip({ ...start, amount: "999" }), /Invalid WIP command/);
  await user(sales);
  await rejected(() => wip(start), /Production or finance/);
  await user(inventory);
  await rejected(() => wipState(), /Production or finance/);
  await user(production);
  await rejected(
    () => wip({ action: "pool", id: randomUUID() }),
    /Finance access/,
  );
  await rejected(
    () => wip(start, randomUUID(), other),
    /Production or finance/,
  );
  await user();
  await db.exec("reset role");
  await db.exec(
    `update public.fiscal_periods set locked=true where company_id='${c}'`,
  );
  await user();
  await rejected(() => wip(start), /open fiscal period/);
  expect((await wipState()).jobs).toHaveLength(0);
});
it("restores open WIP, expense cost pools and private requests without losing material or ledger value", async () => {
  await wipSetup();
  await opening();
  const { pool } = await wipExpense();
  const start = startWip();
  await wip(start);
  await wip({
    action: "allocate",
    id: start.id,
    version: 1,
    date: "2026-12-24",
    pool_id: pool,
    minutes: "30",
  });
  const backup = (
    await db.query<{ s: any }>("select public.company_export($1) s", [c])
  ).rows[0].s;
  backup.files = [];
  expect(backup.tables.manufacturing_jobs).toHaveLength(1);
  const { recoveryTarget } = await import("./recovery-fixture");
  const { restoreCompany } = await import("../scripts/recovery-core.mjs");
  const target = await recoveryTarget([admin]);
  try {
    const result = await restoreCompany(target, backup);
    expect(result.stockValue).toBe("86.0000");
    expect(result.inventoryReconciled).toBe(true);
    expect(
      (
        await target.query<{ s: any }>(
          "select cane_private.wip_control($1) s",
          [c],
        )
      ).rows[0].s,
    ).toMatchObject({
      expected: "7.0000",
      ledger: "7.0000",
      difference: "0.0000",
    });
  } finally {
    await target.close();
  }
}, 30000);
it("writes off failed WIP without recreating consumed materials and reverses that write-off back into WIP", async () => {
  await wipSetup();
  await opening();
  const { pool } = await wipExpense();
  const job = startWip();
  await wip(job);
  await wip({
    action: "allocate",
    id: job.id,
    version: 1,
    date: "2026-12-24",
    pool_id: pool,
    minutes: "30",
  });
  await wip({
    action: "scrap",
    id: job.id,
    version: 2,
    date: "2026-12-24",
    reason: "Synthetic verified spoiled work in progress",
  });
  let s = await wipState();
  expect(s.jobs[0].state).toBe("scrapped");
  expect(s.control.ledger).toBe("0.0000");
  const b = await businessParsed();
  const { summarize } = await import("../src/features/operations/model");
  expect(summarize(b).stockValue).toBe(860000n);
  expect(
    b.operations.events.find((e) => e.kind === "wip_writeoff")?.amount,
  ).toBe("7.0000");
  await wip({ action: "reopen", id: job.id, version: 3, date: "2026-12-25" });
  s = await wipState();
  expect(s.jobs[0].state).toBe("open");
  expect(s.control.ledger).toBe("7.0000");
  expect(
    (await businessParsed()).operations.lots.filter(
      (l) => l.item_id === finished,
    ),
  ).toHaveLength(0);
});
it("reserves only unallocated recorded cost and blocks ledger drift, mapping changes and generic pool bypass", async () => {
  await wipSetup();
  await opening();
  const batch = await make();
  const expense = randomUUID();
  await cmd({
    action: "expense",
    id: expense,
    date: "2026-12-24",
    due_date: "2026-12-31",
    reference: "SYN-RESERVED-EXP",
    supplier_id: supplier,
    expense_account: accounts.expense,
    amount: "9",
  });
  await cmd({
    action: "cost_allocation",
    id: randomUUID(),
    expense_id: expense,
    batch_id: batch,
    amount: "2",
    category: "labour",
    date: "2026-12-24",
    reference: "SYN-PRIOR-ALLOC",
    notes: "Synthetic prior actual allocation",
  });
  const pool = randomUUID();
  await wip({
    action: "pool",
    id: pool,
    expense_id: expense,
    category: "labour",
    total_minutes: "70",
  });
  expect((await wipState()).pools[0].total_cost).toBe("7.0000");
  await rejected(
    () =>
      cmd({
        action: "cost_allocation",
        id: randomUUID(),
        expense_id: expense,
        batch_id: batch,
        amount: "1",
        category: "labour",
        date: "2026-12-24",
        reference: "SYN-POOL-BYPASS",
      }),
    /reviewed WIP cost pool/,
  );
  await db.exec("savepoint drift");
  await cashJournal([
    { account_id: id(113), debit: "0", credit: "1" },
    { account_id: accounts.cash, debit: "1", credit: "0" },
  ]);
  await rejected(() => wip(startWip()), /WIP ledger differs/);
  await db.exec("rollback to drift;release savepoint drift");
  const job = startWip();
  await wip(job);
  await rejected(
    () => wip({ action: "configure", id: c, version: 1, wip_account: id(113) }),
    /mapping freezes/,
  );
  await wip({
    action: "allocate",
    id: job.id,
    version: 1,
    pool_id: pool,
    minutes: "70",
    date: "2026-12-24",
  });
  expect((await wipState()).control.ledger).toBe("11.0000");
  await rejected(
    () =>
      wip({
        action: "finish",
        id: job.id,
        version: 1,
        date: "2026-12-24",
        reference: "SYN-STALE-FINISH",
        output_quantity: "4",
        lot: "SYN-STALE",
        expiry: "2026-12-31",
      }),
    /job changed/,
  );
  await user(production);
  await rejected(
    () => db.query("select * from public.labour_cost_pools"),
    /permission denied/,
  );
  await db.exec("set local role anon");
  await rejected(() => wipState(), /permission denied/);
});
