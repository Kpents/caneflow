// Trusted maintainer tooling for an EMPTY, isolated database only. Never exposed as an RPC.
import assert from "node:assert/strict";
export const recoveryTables = [
  "companies",
  "accounts",
  "fiscal_periods",
  "journals",
  "journal_lines",
  "customers",
  "products",
  "sales_settings",
  "sales_invoices",
  "sales_receipts",
  "sales_credit_notes",
  "pos_sales",
  "sales_schedules",
  "sales_schedule_occurrences",
  "suppliers",
  "stock_items",
  "operation_settings",
  "recipes",
  "stock_locations",
  "operation_events",
  "stock_lots",
  "production_measurements",
  "wip_settings",
  "manufacturing_jobs",
  "labour_cost_pools",
  "sales_returns",
  "inventory_control_settings",
  "stock_counts",
  "invoice_automation",
  "company_profiles",
  "bank_reconciliations",
  "receipt_attachments",
  "business_documents",
  "cash_flow_reviews",
  "staff_directory",
  "setup_imports",
  "acceptance_runs",
  "acceptance_results",
  "acceptance_issues",
  "audit_events",
  "sales_requests",
  "operation_requests",
  "launch_requests",
  "planning_requests",
  "sales_extra_requests",
  "cash_flow_requests",
  "setup_requests",
  "acceptance_requests",
  "return_requests",
  "count_requests",
  "automation_requests",
  "location_requests",
  "measurement_requests",
  "wip_requests",
];
export function verifyManifest(backup) {
  assert.equal(
    backup.format,
    "caneflow-company-v1",
    "Unsupported company backup",
  );
  assert.match(backup.company_id, /^[0-9a-f-]{36}$/i);
  assert.equal(backup.tables.companies.length, 1);
  assert.equal(backup.tables.companies[0].id, backup.company_id);
  for (const table of recoveryTables) {
    assert.ok(Array.isArray(backup.tables[table]), `Missing ${table}`);
    assert.ok(backup.tables[table].length <= 50000, "Table limit exceeded");
    for (const row of backup.tables[table])
      assert.equal(
        table === "companies" ? row.id : row.company_id,
        backup.company_id,
        `Foreign tenant in ${table}`,
      );
  }
  assert.deepEqual(
    Object.keys(backup.tables).sort(),
    [...recoveryTables].sort(),
    "Unexpected backup tables",
  );
  const files = new Map();
  for (const file of backup.files ?? []) {
    assert.ok(!files.has(file.path), "Duplicate evidence path");
    files.set(file.path, file);
  }
  for (const a of backup.tables.receipt_attachments) {
    assert.equal(a.state, "attached", "Incomplete evidence reservation");
    const file = files.get(a.path);
    assert.ok(file, `Missing evidence ${a.path}`);
    assert.equal(file.mime, a.mime);
    assert.equal(
      Buffer.from(file.data, "base64").length,
      a.bytes,
      "Evidence size mismatch",
    );
    files.delete(a.path);
  }
  assert.equal(files.size, 0, "Unexpected evidence files");
}
export async function restoreCompany(db, backup) {
  verifyManifest(backup);
  const existing = await db.query(
    "select count(*)::integer n from public.companies",
  );
  assert.equal(existing.rows[0].n, 0, "Recovery target must be empty");
  await db.exec("begin");
  try {
    for (const table of recoveryTables) {
      const schema = table.endsWith("_requests") ? "cane_private" : "public";
      const rows = backup.tables[table];
      if (!rows.length) continue;
      const columns = (
        await db.query(
          "select column_name,data_type from information_schema.columns where table_schema=$1 and table_name=$2 order by ordinal_position",
          [schema, table],
        )
      ).rows;
      const names = columns.map((c) => c.column_name);
      for (const row of rows) {
        assert.deepEqual(
          Object.keys(row).sort(),
          [...names].sort(),
          `Schema differs for ${table}`,
        );
        for (const c of columns)
          if (c.data_type === "numeric" && row[c.column_name] !== null) {
            assert.equal(
              typeof row[c.column_name],
              "string",
              "Numeric backup values must be decimal strings",
            );
            assert.match(
              row[c.column_name],
              /^-?(0|[1-9]\d{0,15})(\.\d{1,4})?$/,
              "Invalid numeric backup value",
            );
          }
      }
      let ordered = rows;
      if (table === "journals") {
        const pending = [...rows],
          done = new Set();
        ordered = [];
        while (pending.length) {
          const i = pending.findIndex(
            (j) => !j.reversal_of || done.has(j.reversal_of),
          );
          assert.ok(i >= 0, "Missing or cyclic reversal dependency");
          const j = pending.splice(i, 1)[0];
          done.add(j.id);
          ordered.push({ ...j, state: "pending" });
        }
      }
      if (table === "companies")
        ordered = rows.map((row) => ({ ...row, environment: "development" }));
      if (table === "invoice_automation")
        ordered = rows.map((row) => ({
          ...row,
          enabled: false,
          version: row.version + 1,
          last_status:
            "Paused after isolated recovery; administrator review required",
        }));
      // Identifiers come exclusively from the fixed allowlist and trusted schema catalogue.
      const quoted = names
        .map((x) => '"' + x.replaceAll('"', '""') + '"')
        .join(",");
      for (const row of ordered)
        await db.query(
          `insert into ${schema}.${table} (${quoted}) select ${quoted} from jsonb_populate_record(null::${schema}.${table},$1::jsonb)`,
          [JSON.stringify(row)],
        );
      if (table === "journal_lines")
        await db.exec(
          "update public.journals set state='posted' where state='pending'",
        );
    }
    await db.exec("set constraints all immediate");
    const balance = await db.query(
      "select coalesce(sum(debit-credit),0)::text difference from public.journal_lines",
    );
    assert.equal(
      BigInt(balance.rows[0].difference.replace(".", "")),
      0n,
      "Unbalanced restored ledger",
    );
    const badLots = await db.query(
      `select count(*)::integer n from public.stock_lots where remaining<0 or remaining>quantity or remaining_value<0 or remaining_value>value`,
    );
    assert.equal(badLots.rows[0].n, 0, "Invalid restored stock");
    const stock = await db.query(
      `select coalesce(sum(remaining_value),0)::text value from public.stock_lots`,
    );
    const inventory = await db.query(
      `select coalesce(sum(l.debit-l.credit),0)::text value from public.journal_lines l join public.operation_settings s on s.company_id=l.company_id and l.account_id in(s.raw,s.packaging,s.finished)`,
    );
    const counts = Object.fromEntries(
      recoveryTables.map((t) => [t, backup.tables[t].length]),
    );
    const wip = await db.query("select cane_private.wip_control($1) control", [
      backup.company_id,
    ]);
    assert.equal(
      BigInt(wip.rows[0].control.difference.replace(".", "")),
      0n,
      "Restored WIP does not reconcile",
    );
    await db.exec("commit");
    return {
      wipReconciled: true,
      wipControl: wip.rows[0].control,
      counts,
      trialBalanceDifference: balance.rows[0].difference,
      stockValue: stock.rows[0].value,
      inventoryLedger: inventory.rows[0].value,
      inventoryReconciled: stock.rows[0].value === inventory.rows[0].value,
      evidenceFiles: backup.tables.receipt_attachments.length,
    };
  } catch (e) {
    await db.exec("rollback");
    throw e;
  }
}
