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
  });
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
