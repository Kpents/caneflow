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
