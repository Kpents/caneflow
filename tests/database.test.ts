import {storageStub} from "./storage-stub";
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
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const company = id(1),
  otherCompany = id(2),
  admin = id(10),
  accountant = id(11),
  sales = id(12),
  outsider = id(13),
  cash = id(20),
  capital = id(21),
  foreignAccount = id(22),
  period = id(30);
let db: PGlite;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create schema auth;
 create table auth.users(id uuid primary key);
 create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 grant usage on schema auth,public to authenticated,anon; grant execute on function auth.uid() to authenticated,anon;`);
await db.exec(storageStub);
  for (const file of readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    await db.exec(readFileSync(`supabase/migrations/${file}`, "utf8"));
  await db.exec(`insert into auth.users values('${admin}'),('${accountant}'),('${sales}'),('${outsider}');
 insert into public.companies(id,name) values('${company}','Synthetic SoCane'),('${otherCompany}','Other tenant');
 insert into public.memberships values('${company}','${admin}','administrator'),('${company}','${accountant}','accountant'),('${company}','${sales}','sales'),('${otherCompany}','${outsider}','accountant');
 insert into public.accounts(id,company_id,code,name,kind) values('${cash}','${company}','1010','Demo bank','Asset'),('${capital}','${company}','3000','Demo capital','Equity'),('${foreignAccount}','${otherCompany}','1010','Foreign bank','Asset');
 insert into public.fiscal_periods(id,company_id,name,starts_on,ends_on) values('${period}','${company}','December','2026-12-01','2026-12-31');`);
}, 60000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.exec("begin;");
  await asUser(admin);
});
afterEach(async () => {
  await db.exec("rollback;");
});
async function asUser(user: string) {
  await db.exec("set local role authenticated;");
  await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
}
const lines = (amount = "0.3") => [
  { account_id: cash, debit: "0.1", credit: "0" },
  { account_id: cash, debit: "0.2", credit: "0" },
  { account_id: capital, debit: "0", credit: amount },
];
async function post(
  key = randomUUID(),
  data = lines(),
  reference = `TEST-${key}`,
  date = "2026-12-24",
  tenant = company,
) {
  const result = await db.query<{ id: string }>(
    "select public.post_journal($1,$2,$3,$4,$5,$6::jsonb) as id",
    [
      tenant,
      key,
      date,
      reference,
      "Synthetic integrity test",
      JSON.stringify(data),
    ],
  );
  await db.exec("set constraints all immediate; set constraints all deferred;");
  return result.rows[0].id;
}
async function rejects(operation: () => Promise<unknown>, pattern: RegExp) {
  await db.exec("savepoint rejected_operation;");
  try {
    await expect(operation()).rejects.toThrow(pattern);
  } finally {
    await db.exec(
      "rollback to savepoint rejected_operation; release savepoint rejected_operation;",
    );
  }
}

const customerId = id(101),
  productId = id(102),
  invoiceId = id(103),
  ar = id(104),
  revenue = id(105),
  cash2 = id(106),
  momo = id(107);
async function salesCommand(
  command: Record<string, unknown>,
  key = randomUUID(),
  tenant = company,
) {
  const result = await db.query<{ id: string }>(
    "select public.sales_command($1,$2,$3::jsonb) id",
    [tenant, key, JSON.stringify(command)],
  );
  await db.exec("set constraints all immediate; set constraints all deferred;");
  return result.rows[0].id;
}
const draftCommand = () => ({
  action: "draft",
  id: invoiceId,
  version: 0,
  customer_id: customerId,
  date: "2026-12-24",
  due_date: "2026-12-31",
  notes: "Synthetic",
  lines: [{ product_id: productId, quantity: "3" }],
});
async function salesSetup() {
  await db.exec(
    `reset role; insert into public.accounts(id,company_id,code,name,kind) values('${ar}','${company}','1100','Synthetic receivable','Asset'),('${revenue}','${company}','4010','Synthetic revenue','Revenue'),('${cash2}','${company}','1000','Synthetic cash','Asset'),('${momo}','${company}','1020','Synthetic mobile money','Asset');`,
  );
  await asUser(admin);
  await salesCommand({
    action: "settings",
    id: company,
    receivable: ar,
    revenue,
    cash: cash2,
    bank: cash,
    mobile_money: momo,
  });
  await salesCommand({
    action: "customer",
    id: customerId,
    version: 0,
    name: "Synthetic customer",
    email: "",
    phone: "",
    address: "",
    active: true,
  });
  await salesCommand({
    action: "product",
    id: productId,
    version: 0,
    name: "Synthetic juice",
    sku: "QA-250",
    size_ml: 250,
    price: "0.1001",
    active: true,
  });
  await salesCommand(draftCommand());
}
describe("Sales subledger database boundary", () => {
  beforeEach(salesSetup);
  const postInvoice = () =>
    salesCommand({ action: "post", id: invoiceId, version: 1 });
  const receipt = (amount = "0.1", receiptId = randomUUID()) =>
    salesCommand({
      action: "receipt",
      id: receiptId,
      invoice_id: invoiceId,
      date: "2026-12-25",
      amount,
      method: "mobile_money",
      reference: `SYN-${receiptId}`,
    });
  it("uses exact server prices and does not trust client totals", async () => {
    const r = await db.query<{
      v: { invoices: { total: string; lines: { total: string }[] }[] };
    }>("select public.sales_snapshot($1) v", [company]);
    expect(r.rows[0].v.invoices[0].total).toBe("0.3003");
    expect(r.rows[0].v.invoices[0].lines[0].total).toBe("0.3003");
    expect((await db.query("select * from public.journals")).rows).toHaveLength(
      0,
    );
  });
  it("replays commands exactly and rejects conflicts and stale drafts", async () => {
    const key = randomUUID(),
      cmd = { action: "post", id: invoiceId, version: 1 };
    expect(await salesCommand(cmd, key)).toBe(await salesCommand(cmd, key));
    expect((await db.query("select * from public.journals")).rows).toHaveLength(
      1,
    );
    await rejects(
      () => salesCommand({ ...cmd, version: 2 }, key),
      /Idempotency/,
    );
    await rejects(() => salesCommand(draftCommand()), /changed/);
    await rejects(
      () => salesCommand({ action: "post", id: invoiceId }),
      /version required/,
    );
  });
  it("posts receivable/revenue, partial receipts and complete reversals", async () => {
    await postInvoice();
    const receiptId = await receipt();
    let s = (
      await db.query<{ v: { invoices: { paid: string }[] } }>(
        "select public.sales_snapshot($1) v",
        [company],
      )
    ).rows[0].v;
    expect(s.invoices[0].paid).toBe("0.1000");
    await rejects(() => receipt("0.2004"), /exceeds/);
    await rejects(
      () =>
        salesCommand({
          action: "cancel",
          id: invoiceId,
          date: "2026-12-26",
          reason: "Synthetic correction",
        }),
      /Reverse all receipts/,
    );
    await salesCommand({
      action: "reverse_receipt",
      id: receiptId,
      date: "2026-12-26",
      reason: "Synthetic correction",
    });
    await salesCommand({
      action: "cancel",
      id: invoiceId,
      date: "2026-12-26",
      reason: "Synthetic correction",
    });
    const totals = await db.query<{ debit: string; credit: string }>(
      "select sum(debit)::text debit,sum(credit)::text credit from public.journal_lines",
    );
    expect(totals.rows[0].debit).toBe(totals.rows[0].credit);
    const balances = await db.query<{ balance: string }>(
      "select balance from public.trial_balance",
    );
    expect(balances.rows.every((r) => Number(r.balance) === 0)).toBe(true);
  });
  it("blocks sales staff from finance, product review and cross-company access", async () => {
    await asUser(sales);
    await salesCommand({
      ...draftCommand(),
      version: 1,
      notes: "Updated by sales",
    });
    await rejects(
      () => salesCommand({ action: "post", id: invoiceId, version: 2 }),
      /Not authorized/,
    );
    await rejects(
      () =>
        salesCommand({
          action: "product",
          id: productId,
          version: 1,
          name: "Wrong",
        }),
      /Not authorized/,
    );
    await rejects(
      () => db.query("select public.sales_snapshot($1)", [otherCompany]),
      /Not authorized/,
    );
    expect((await db.query("select * from public.accounts")).rows).toHaveLength(
      0,
    );
    await rejects(
      () => db.exec(`update public.sales_invoices set total=1`),
      /permission denied/,
    );
    await asUser(outsider);
    expect(
      (await db.query("select * from public.sales_invoices")).rows,
    ).toHaveLength(0);
  });
  it("blocks inactive products, foreign products and noninteger quantities", async () => {
    await rejects(
      () =>
        salesCommand({
          ...draftCommand(),
          version: 1,
          lines: [{ product_id: foreignAccount, quantity: "1" }],
        }),
      /Product must/,
    );
    await rejects(
      () =>
        salesCommand({
          ...draftCommand(),
          version: 1,
          lines: [{ product_id: productId, quantity: "1.5" }],
        }),
      /whole bottle/,
    );
    await salesCommand({
      action: "product",
      id: productId,
      version: 1,
      name: "Synthetic juice",
      sku: "QA-250",
      size_ml: 250,
      price: "0.2",
      active: false,
    });
    await rejects(postInvoice, /price changed/);
  });
  it("requires an open period and production tax approval", async () => {
    await db.query("select public.set_period_lock($1,$2,true,$3)", [
      company,
      period,
      "Synthetic lock",
    ]);
    await rejects(postInvoice, /open fiscal period/);
    await db.exec(
      `reset role;update public.companies set environment='production' where id='${company}'`,
    );
    await asUser(admin);
    await rejects(postInvoice, /development-only/);
  });
  it("keeps posted customer/product facts and protects linked journal reversals", async () => {
    await postInvoice();
    const i = (
      await db.query<{ journal_id: string }>(
        "select journal_id from public.sales_invoices where id=$1",
        [invoiceId],
      )
    ).rows[0];
    await rejects(
      () =>
        db.query("select public.reverse_journal($1,$2,$3,$4,$5)", [
          company,
          i.journal_id,
          randomUUID(),
          "2026-12-26",
          "Wrong route",
        ]),
      /sales workspace/,
    );
    await salesCommand({
      action: "customer",
      id: customerId,
      version: 1,
      name: "New name",
      active: true,
    });
    expect(
      (
        await db.query<{ n: string }>(
          "select customer_snapshot->>'name' n from public.sales_invoices where id=$1",
          [invoiceId],
        )
      ).rows[0].n,
    ).toBe("Synthetic customer");
    await db.exec("reset role;");
    await rejects(
      () =>
        db.exec(
          `update public.sales_invoices set notes='Changed' where id='${invoiceId}'`,
        ),
      /immutable/,
    );
  });
  it("freezes account mappings after posting and prevents receipt backdating", async () => {
    await postInvoice();
    await rejects(
      () =>
        salesCommand({
          action: "settings",
          id: company,
          receivable: ar,
          revenue,
          cash: cash2,
          bank: cash,
          mobile_money: momo,
        }),
      /freeze/,
    );
    await rejects(
      () =>
        salesCommand({
          action: "receipt",
          id: randomUUID(),
          invoice_id: invoiceId,
          amount: "0.1",
          date: "2026-12-23",
          method: "cash",
          reference: "Early",
        }),
      /predate/,
    );
  });
  it("supports empty customer/product setup and rejects anonymous snapshots", async () => {
    await db.exec("set local role anon;");
    await rejects(
      () => db.query("select public.sales_snapshot($1)", [company]),
      /permission denied/,
    );
  });
});
describe("PostgreSQL accounting boundary (PGlite, not a hosted Supabase project)", () => {
  it("returns a consistent string-valued snapshot only to authorized finance members", async () => {
    await post();
    const result = await db.query<{ snapshot: unknown }>(
      "select public.accounting_snapshot($1) as snapshot",
      [company],
    );
    const snapshot = result.rows[0].snapshot as {
      journals: { lines: { debit: string }[] }[];
      accounts: unknown[];
    };
    expect(snapshot.journals[0].lines[0].debit).toBe("0.1000");
    expect(snapshot.accounts).toHaveLength(2);
    await asUser(sales);
    await rejects(
      () => db.query("select public.accounting_snapshot($1)", [company]),
      /Not authorized/,
    );
    await asUser(outsider);
    await rejects(
      () => db.query("select public.accounting_snapshot($1)", [company]),
      /Not authorized/,
    );
  });
  it("audits account creation and restricts fiscal period creation to administrators", async () => {
    await asUser(accountant);
    await db.query("select public.create_account($1,$2,$3,$4)", [
      company,
      "6100",
      "Synthetic utilities",
      "Expense",
    ]);
    expect((await db.query("select * from public.accounts")).rows).toHaveLength(
      3,
    );
    await rejects(
      () =>
        db.query("select public.create_fiscal_period($1,$2,$3,$4)", [
          company,
          "January",
          "2027-01-01",
          "2027-01-31",
        ]),
      /Not authorized/,
    );
    await asUser(admin);
    await db.query("select public.create_fiscal_period($1,$2,$3,$4)", [
      company,
      "January",
      "2027-01-01",
      "2027-01-31",
    ]);
    await rejects(
      () =>
        db.query("select public.create_fiscal_period($1,$2,$3,$4)", [
          company,
          "Overlap",
          "2027-01-15",
          "2027-02-28",
        ]),
      /overlap/,
    );
    expect(
      (await db.query("select * from public.audit_events")).rows,
    ).toHaveLength(2);
  });
  it("preserves maximum supported monetary precision", async () => {
    await post(randomUUID(), [
      { account_id: cash, debit: "9999999999999999.9999", credit: "0" },
      { account_id: capital, debit: "0", credit: "9999999999999999.9999" },
    ]);
    expect(
      (
        await db.query<{ debit: string }>(
          `select debit from public.trial_balance where account_id='${cash}'`,
        )
      ).rows[0].debit,
    ).toBe("9999999999999999.9999");
  });
  it("normalizes references and permits exact retries after locking", async () => {
    const key = randomUUID();
    const journal = await post(key, lines(), "  TRIMMED-REF  ");
    await db.query("select public.set_period_lock($1,$2,true,$3)", [
      company,
      period,
      "Synthetic close",
    ]);
    expect(await post(key, lines(), "TRIMMED-REF")).toBe(journal);
    expect(
      (
        await db.query<{ reference: string }>(
          "select reference from public.journals",
        )
      ).rows[0].reference,
    ).toBe("TRIMMED-REF");
  });
  it("allows an exact historical reversal after an account is deactivated", async () => {
    const original = await post();
    await db.exec("reset role;");
    await db.query("update public.accounts set active=false where id=$1", [
      cash,
    ]);
    await asUser(admin);
    await rejects(() => post(), /active/);
    await db.query("select public.reverse_journal($1,$2,$3,$4,$5)", [
      company,
      original,
      randomUUID(),
      "2026-12-25",
      "Synthetic inactive account correction",
    ]);
    expect(
      (
        await db.query<{ balance: string }>(
          "select balance from public.trial_balance",
        )
      ).rows.every((row) => row.balance === "0.0000"),
    ).toBe(true);
  });
  it("posts precise balanced lines with string read models and audit", async () => {
    await post();
    const result = await db.query<{ debit: string; balance: string }>(
      `select debit,balance from public.trial_balance where account_id='${cash}'`,
    );
    expect(result.rows[0]).toEqual({ debit: "0.3000", balance: "0.3000" });
    expect(
      (await db.query("select * from public.audit_events")).rows,
    ).toHaveLength(1);
  });
  it("returns the same ID for a retry and rejects changed payload or duplicate source reference", async () => {
    const key = randomUUID();
    const journal = await post(key, lines(), "DUP-1");
    expect(await post(key, lines(), "DUP-1")).toBe(journal);
    await rejects(() => post(key, lines("0.4"), "DUP-1"), /Idempotency/);
    await rejects(
      () => post(randomUUID(), lines(), "DUP-1"),
      /unique constraint/,
    );
    expect((await db.query("select * from public.journals")).rows).toHaveLength(
      1,
    );
  });
  it("rolls back all effects of an unbalanced request", async () => {
    await rejects(() => post(randomUUID(), lines("0.4")), /balance/);
    expect((await db.query("select * from public.journals")).rows).toHaveLength(
      0,
    );
    expect(
      (await db.query("select * from public.audit_events")).rows,
    ).toHaveLength(0);
  });
  it("rejects excess precision, negative amounts, numeric JSON and invalid sides", async () => {
    for (const debit of ["0.00001", "-1", "1e3"]) {
      const data = lines();
      data[0].debit = debit;
      await rejects(() => post(randomUUID(), data), /decimal strings/);
    }
    const invalid = lines();
    invalid[0].credit = "1";
    await rejects(() => post(randomUUID(), invalid), /positive side/);
    const numeric = lines() as unknown as {
      account_id: string;
      debit: unknown;
      credit: string;
    }[];
    numeric[0].debit = 0.1;
    await rejects(
      () => post(randomUUID(), numeric as ReturnType<typeof lines>),
      /decimal strings/,
    );
  });
  it("denies cross-tenant account IDs and unauthorized company posting", async () => {
    const data = lines();
    data[0].account_id = foreignAccount;
    await rejects(() => post(randomUUID(), data), /belong to this company/);
    await rejects(
      () => post(randomUUID(), lines(), undefined, undefined, otherCompany),
      /Not authorized/,
    );
  });
  it("isolates reads across tenants and hides finance from sales", async () => {
    await post();
    await asUser(outsider);
    expect((await db.query("select * from public.journals")).rows).toHaveLength(
      0,
    );
    expect(
      (await db.query("select * from public.ledger_lines")).rows,
    ).toHaveLength(0);
    expect(
      (await db.query("select * from public.trial_balance")).rows,
    ).toHaveLength(1);
    await asUser(sales);
    expect((await db.query("select * from public.accounts")).rows).toHaveLength(
      0,
    );
    await rejects(() => post(), /Not authorized/);
  });
  it("denies anonymous access, direct writes and membership escalation", async () => {
    await rejects(
      () =>
        db.exec(
          `insert into public.memberships values('${otherCompany}','${admin}','administrator')`,
        ),
      /permission denied/,
    );
    await rejects(
      () => db.exec(`update public.accounts set name='Changed'`),
      /permission denied/,
    );
    await rejects(
      () =>
        db.exec(
          `select cane_private.post_core('${company}','${randomUUID()}','2026-12-24','X','X','[]',null)`,
        ),
      /permission denied/,
    );
    await db.exec("set local role anon;");
    await rejects(
      () => db.exec("select * from public.journals"),
      /permission denied/,
    );
    await rejects(() => post(), /permission denied/);
  });
  it("respects period locks and restricts reopening to administrators", async () => {
    await post();
    await db.query("select public.set_period_lock($1,$2,true,$3)", [
      company,
      period,
      "Synthetic close",
    ]);
    await rejects(() => post(), /open fiscal period/);
    await asUser(accountant);
    await rejects(
      () =>
        db.query("select public.set_period_lock($1,$2,false,$3)", [
          company,
          period,
          "Reopen",
        ]),
      /Not authorized/,
    );
    await asUser(admin);
    await db.query("select public.set_period_lock($1,$2,false,$3)", [
      company,
      period,
      "Approved synthetic correction",
    ]);
    await post();
  });
  it("creates one inverse reversal and preserves original lines", async () => {
    const original = await post();
    const key = randomUUID();
    const params = [
      company,
      original,
      key,
      "2026-12-25",
      "Synthetic correction",
    ];
    const reversal = await db.query<{ id: string }>(
      "select public.reverse_journal($1,$2,$3,$4,$5) as id",
      params,
    );
    expect(
      (
        await db.query<{ id: string }>(
          "select public.reverse_journal($1,$2,$3,$4,$5) as id",
          params,
        )
      ).rows[0].id,
    ).toBe(reversal.rows[0].id);
    expect(
      (
        await db.query<{ balance: string }>(
          "select balance from public.trial_balance",
        )
      ).rows.every((r) => r.balance === "0.0000"),
    ).toBe(true);
    await rejects(
      () =>
        db.query("select public.reverse_journal($1,$2,$3,$4,$5)", [
          company,
          original,
          randomUUID(),
          "2026-12-26",
          "Again",
        ]),
      /unique constraint/,
    );
  });
  it("enforces immutability and balanced-journal checks even for privileged SQL mistakes", async () => {
    const original = await post();
    await db.exec("reset role;");
    await rejects(
      () =>
        db.exec(
          `update public.journals set description='Changed' where id='${original}'`,
        ),
      /immutable/,
    );
    await rejects(
      () =>
        db.exec(
          `delete from public.journal_lines where journal_id='${original}'`,
        ),
      /immutable/,
    );
    await rejects(
      () => db.exec(`update public.audit_events set action='Changed'`),
      /immutable/,
    );
    await rejects(
      () =>
        db.exec(
          `insert into public.journals(company_id,period_id,idempotency_key,reference,posting_date,description,request,posted_by) values('${company}','${period}','${randomUUID()}','BAD','2026-12-24','Bad header','{}','${admin}'); set constraints all immediate;`,
        ),
      /balanced lines/,
    );
  });
  it("prevents overlapping periods and date edits that exclude posted journals", async () => {
    await post();
    await db.exec("reset role;");
    await rejects(
      () =>
        db.exec(
          `insert into public.fiscal_periods(company_id,name,starts_on,ends_on) values('${company}','Overlap','2026-12-15','2027-01-01')`,
        ),
      /cannot overlap/,
    );
    await rejects(
      () =>
        db.exec(
          `update public.fiscal_periods set ends_on='2026-12-20' where id='${period}'`,
        ),
      /include existing journals/,
    );
  });
});
