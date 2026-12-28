import { storageStub } from "./storage-stub";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, beforeEach, afterEach, it, expect } from "vitest";
let db: PGlite;
const c = "22222222-0000-4000-8000-000000000001",
  other = "22222222-0000-4000-8000-000000000002",
  admin = "22222222-0000-4000-8000-000000000010",
  sales = "22222222-0000-4000-8000-000000000011",
  bank = "22222222-0000-4000-8000-000000000020",
  capital = "22222222-0000-4000-8000-000000000021";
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
    `insert into auth.users values('${admin}'),('${sales}');insert into public.companies(id,name) values('${c}','Synthetic'),('${other}','Other');insert into public.memberships values('${c}','${admin}','administrator'),('${c}','${sales}','sales');insert into public.accounts(id,company_id,code,name,kind) values('${bank}','${c}','1010','Bank','Asset'),('${capital}','${c}','3000','Capital','Equity');insert into public.fiscal_periods(company_id,name,starts_on,ends_on) values('${c}','December','2026-12-01','2026-12-31');`,
  );
}, 60000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.exec("begin");
  await user(admin);
});
afterEach(async () => {
  await db.exec("rollback");
});
async function user(uid: string) {
  await db.exec("set local role authenticated");
  await db.query("select set_config('request.jwt.claim.sub',$1,true)", [uid]);
}
async function cmd(
  command: Record<string, unknown>,
  key = randomUUID(),
  company = c,
) {
  return (
    await db.query<{ id: string }>(
      "select public.launch_command($1,$2,$3::jsonb) id",
      [company, key, JSON.stringify(command)],
    )
  ).rows[0].id;
}
async function snapshot() {
  return (
    await db.query<{ s: any }>("select public.launch_snapshot($1) s", [c])
  ).rows[0].s;
}
async function reject(fn: () => Promise<unknown>, re: RegExp) {
  await db.exec("savepoint bad");
  try {
    await expect(fn()).rejects.toThrow(re);
  } finally {
    await db.exec("rollback to bad;release bad");
  }
}
async function post(amount = "100.0000", date = "2026-12-02") {
  await db.query(
    "select public.post_journal($1,$2,$3,$4,$5,$6::jsonb)",
    [
      c,
      randomUUID(),
      date,
      randomUUID(),
      "Synthetic capital",
      [
        { account_id: bank, debit: amount, credit: "0" },
        { account_id: capital, debit: "0", credit: amount },
      ].map((x) => x),
    ].map((x, i) => (i === 5 ? JSON.stringify(x) : x)),
  );
  await db.exec("set constraints all immediate;set constraints all deferred;");
}
const draft = (line: string, amount = "100.0000") => ({
  action: "reconciliation_save",
  id: randomUUID(),
  account_id: bank,
  reference: randomUUID(),
  starts_on: "2026-12-01",
  ends_on: "2026-12-10",
  opening: "0",
  closing: amount,
  rows: [
    {
      id: "row1",
      date: "2026-12-03",
      description: "Deposit",
      amount,
      line_id: line,
    },
  ],
});
it("saves confirmed details with stale edit protection and exact replay", async () => {
  const key = randomUUID(),
    p = {
      action: "profile",
      version: 1,
      legal_name: "Synthetic Ltd",
      tax_status: "unconfirmed",
    };
  await cmd(p, key);
  await cmd(p, key);
  expect((await snapshot()).profile.version).toBe(2);
  await reject(() => cmd({ ...p, legal_name: "Changed" }), /changed/);
  await reject(() => cmd({ ...p, version: 2 }, key), /Retry key/);
});
it("finalizes matched statement and keeps immutable facts", async () => {
  await post();
  const s = await snapshot(),
    d = draft(s.lines.find((l: any) => l.account_id === bank).id),
    id = await cmd(d);
  await cmd({ action: "reconciliation_finalize", id, version: 1 });
  expect((await snapshot()).reconciliations[0]).toMatchObject({
    state: "finalized",
    book_closing: "100.0000",
    book_changed: false,
  });
  await reject(() => cmd({ ...d, version: 2 }), /immutable/);
  await post("5", "2026-12-05");
  expect((await snapshot()).reconciliations[0].book_changed).toBe(true);
});
it("carries outstanding book entries into the next statement without duplicate matches", async () => {
  await post("100");
  await post("20", "2026-12-04");
  const lines = (await snapshot()).lines.filter(
    (l: any) => l.account_id === bank,
  );
  const d = draft(lines.find((l: any) => l.amount === "100.0000").id);
  await cmd(d);
  await cmd({ action: "reconciliation_finalize", id: d.id, version: 1 });
  const next = {
    ...draft(lines.find((l: any) => l.amount === "20.0000").id, "20"),
    starts_on: "2026-12-11",
    ends_on: "2026-12-20",
    opening: "100",
    closing: "120",
    rows: [
      {
        id: "row2",
        date: "2026-12-12",
        description: "Delayed deposit",
        amount: "20",
        line_id: lines.find((l: any) => l.amount === "20.0000").id,
      },
    ],
  };
  await cmd(next);
  await cmd({ action: "reconciliation_finalize", id: next.id, version: 1 });
  expect(
    (await snapshot()).reconciliations.filter(
      (r: any) => r.state === "finalized",
    ),
  ).toHaveLength(2);
});
it("rejects unmatched rows, altered amounts, duplicate matches and statement imbalance", async () => {
  await post();
  const line = (await snapshot()).lines.find(
    (l: any) => l.account_id === bank,
  ).id;
  const d = draft(line);
  await cmd({ ...d, rows: [{ ...d.rows[0], line_id: "" }] });
  await reject(
    () => cmd({ action: "reconciliation_finalize", id: d.id, version: 1 }),
    /Every statement/,
  );
  await cmd({
    ...d,
    version: 1,
    closing: "99",
    rows: [{ ...d.rows[0], amount: "99" }],
  });
  await reject(
    () => cmd({ action: "reconciliation_finalize", id: d.id, version: 2 }),
    /amount must equal/,
  );
  await cmd({
    ...d,
    version: 2,
    closing: "200",
    rows: [...d.rows, { ...d.rows[0], id: "row2" }],
  });
  await reject(
    () => cmd({ action: "reconciliation_finalize", id: d.id, version: 3 }),
    /already matched/,
  );
  await cmd({ ...d, version: 3, closing: "101" });
  await reject(
    () => cmd({ action: "reconciliation_finalize", id: d.id, version: 4 }),
    /opening to closing/,
  );
});
it("denies cross-company, sales-role, anonymous and direct table writes", async () => {
  await reject(
    () => cmd({ action: "profile" }, randomUUID(), other),
    /Finance access/,
  );
  await user(sales);
  await reject(() => snapshot(), /Finance access/);
  await reject(() => cmd({ action: "profile" }), /Finance access/);
  await user(admin);
  await reject(
    () =>
      db.exec(`insert into public.company_profiles(company_id) values('${c}')`),
    /permission denied/,
  );
  await db.exec("set local role anon");
  await reject(() => snapshot(), /permission denied/);
});
it("blocks malformed decimals and foreign reconciliation IDs without changing another tenant", async () => {
  await post();
  const d = draft(
    (await snapshot()).lines.find((l: any) => l.account_id === bank).id,
  );
  await reject(() => cmd({ ...d, opening: "NaN" }), /exact decimal/);
  await reject(
    () => cmd({ ...d, rows: [{ ...d.rows[0], amount: 100 }] }),
    /exact statement/,
  );
  await db.exec("reset role");
  await db.query(
    `insert into public.accounts(id,company_id,code,name,kind) values($1,$2,'1010','Other bank','Asset')`,
    [randomUUID(), other],
  );
  const foreign = randomUUID();
  await db.query(
    `insert into public.bank_reconciliations(id,company_id,account_id,reference,starts_on,ends_on,opening,closing) select $1,$2,id,'Other','2026-12-01','2026-12-10',0,0 from public.accounts where company_id=$2`,
    [foreign, other],
  );
  await user(admin);
  await reject(() => cmd({ ...d, id: foreign }), /unavailable|foreign key/);
});
it("restricts receipt storage to reserved company evidence and immutable objects", async () => {
  await post();
  await db.exec("reset role");
  const event = randomUUID(),
    attachment = randomUUID();
  const journal = (
    await db.query<{ id: string }>(
      "select id from public.journals where company_id=$1",
      [c],
    )
  ).rows[0].id;
  await db.query(
    "insert into public.operation_events(id,company_id,kind,reference,date,amount,detail,journal_id) values($1,$2,'expense','Synthetic receipt','2026-12-02',100,'{}',$3)",
    [event, c, journal],
  );
  await user(admin);
  const args = [
    c,
    attachment,
    event,
    "Synthetic.pdf",
    "application/pdf",
    4,
    false,
  ];
  await db.query(
    "select public.attachment_command($1,$2,$3,$4,$5,$6,$7)",
    args,
  );
  const path = c + "/" + event + "/" + attachment + ".pdf";
  await reject(
    () =>
      db.query(
        "insert into storage.objects(bucket_id,name,metadata) values('caneflow-receipts',$1,'{}')",
        [other + "/" + event + "/" + attachment + ".pdf"],
      ),
    /row-level/,
  );
  await db.query(
    "insert into storage.objects(bucket_id,name,metadata) values('caneflow-receipts',$1,$2::jsonb)",
    [path, JSON.stringify({ size: 4, mimetype: "application/pdf" })],
  );
  await db.query("select public.attachment_command($1,$2,$3,$4,$5,$6,$7)", [
    ...args.slice(0, 6),
    true,
  ]);
  expect(
    (await db.query<{ s: any }>("select public.attachment_snapshot($1) s", [c]))
      .rows[0].s[0].state,
  ).toBe("attached");
  await db.query("update storage.objects set metadata='{}' where name=$1", [
    path,
  ]);
  expect(
    (
      await db.query<{ metadata: any }>(
        "select metadata from storage.objects where name=$1",
        [path],
      )
    ).rows[0].metadata.size,
  ).toBe(4);
  await user(sales);
  expect(
    (
      await db.query(
        "select * from storage.objects where bucket_id='caneflow-receipts'",
      )
    ).rows,
  ).toHaveLength(0);
  await reject(
    () => db.query("select public.attachment_snapshot($1)", [c]),
    /Finance access/,
  );
});
it("exports exact records and restores them in an empty isolated database", async () => {
  await post("9999999999999999.1234");
  await cmd({
    action: "profile",
    version: 1,
    legal_name: "Synthetic export",
    tax_status: "unconfirmed",
  });
  const backup = (
    await db.query<{ s: any }>("select public.company_export($1) s", [c])
  ).rows[0].s;
  backup.files = [];
  expect(backup.tables.journal_lines[0].debit).toBeTypeOf("string");
  const { restoreCompany } = await import("../scripts/recovery-core.mjs");
  const target = new PGlite();
  try {
    await target.exec(
      `create role anon;create role authenticated;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth,public to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;`,
    );
    await target.exec(storageStub);
    for (const f of readdirSync("supabase/migrations")
      .filter((x) => x.endsWith(".sql"))
      .sort())
      await target.exec(readFileSync("supabase/migrations/" + f, "utf8"));
    await target.query("insert into auth.users values($1)", [admin]);
    const result = await restoreCompany(target, backup);
    expect(result.trialBalanceDifference).toBe("0.0000");
    expect(result.counts.journal_lines).toBe(2);
    expect(
      (
        await target.query(
          "select debit::text from public.journal_lines where debit>0",
        )
      ).rows[0].debit,
    ).toBe("9999999999999999.1234");
    expect(
      (await target.query("select legal_name from public.company_profiles"))
        .rows[0].legal_name,
    ).toBe("Synthetic export");
    await expect(restoreCompany(target, backup)).rejects.toThrow(
      "must be empty",
    );
  } finally {
    await target.close();
  }
  await user(sales);
  await reject(
    () => db.query("select public.company_export($1)", [c]),
    /Administrator/,
  );
}, 30000);
