import { units } from "../accounting/ledger";
import type { SalesState } from "../sales/model";
import type { OperationsState } from "../operations/model";
export const headers = {
  products: [
    "id",
    "version",
    "sku",
    "name",
    "size_ml",
    "price",
    "wholesale_price",
    "active",
  ],
  customers: ["id", "version", "name", "email", "phone", "address", "active"],
  suppliers: ["id", "version", "name", "email", "phone", "address", "active"],
  items: [
    "id",
    "version",
    "sku",
    "name",
    "kind",
    "unit",
    "product_sku",
    "minimum",
    "active",
  ],
  recipes: [
    "id",
    "version",
    "name",
    "output_sku",
    "input_sku",
    "quantity_per_bottle",
    "active",
  ],
  staff: [
    "id",
    "version",
    "staff_code",
    "name",
    "position",
    "work_email",
    "work_phone",
    "starts_on",
    "active",
  ],
} as const;
export type Dataset = keyof typeof headers;
export interface StaffRecord {
  id: string;
  version: number;
  staff_code: string;
  name: string;
  position: string;
  work_email: string;
  work_phone: string;
  starts_on: string | null;
  active: boolean;
}
export interface SetupState {
  sales: SalesState;
  operations: OperationsState;
  staff: StaffRecord[];
  imports: {
    id: string;
    dataset: Dataset;
    filename: string;
    record_count: number;
    created_at: string;
  }[];
  checks: {
    company_profile: boolean;
    open_periods: number;
    opening_events: number;
    individual_access: number;
  };
}
export interface ImportIssue {
  record: number;
  message: string;
}
export type ImportRow = Record<string, unknown> & {
  id: string;
  version: number;
  active: boolean;
  _row: number;
};
export function parseCsv(input: string) {
  if (new TextEncoder().encode(input).length > 512000)
    throw Error("CSV must be at most 500 KB.");
  let text = input.replace(/^\uFEFF/, ""),
    rows: string[][] = [],
    row: string[] = [],
    cell = "",
    quoted = false,
    closed = false;
  function pushCell() {
    if (cell.length > 5000) throw Error("A CSV cell exceeds 5,000 characters.");
    row.push(cell);
    if (row.length > 16) throw Error("CSV has too many columns.");
    cell = "";
    closed = false;
  }
  function pushRow() {
    pushCell();
    if (row.some((x) => x.trim() !== "")) rows.push(row);
    row = [];
    if (rows.length > 201)
      throw Error("Use at most 200 CSV data records per file.");
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\0") throw Error("CSV contains an invalid control character.");
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else cell += c;
      continue;
    }
    if (
      closed &&
      c !== " " &&
      c !== "\t" &&
      c !== "," &&
      c !== "\r" &&
      c !== "\n"
    )
      throw Error("Unexpected text after a quoted CSV field.");
    if (closed && (c === " " || c === "\t")) continue;
    if (c === '"') {
      if (cell !== "")
        throw Error("Quotes must begin at the start of a CSV field.");
      quoted = true;
    } else if (c === ",") pushCell();
    else if (c === "\r" || c === "\n") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      pushRow();
    } else cell += c;
  }
  if (quoted) throw Error("CSV has an unclosed quoted field.");
  if (cell !== "" || row.length || closed) pushRow();
  return rows;
}
function escapeCell(value: string) {
  const safe = /^(\s*[=+@-]|')/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}
function unescapeCell(value: string) {
  return /^(?:''|'\s*[=+@-])/.test(value) ? value.slice(1) : value;
}
export function csvFile(rows: string[][]) {
  return (
    "\uFEFF" +
    rows.map((r) => r.map(escapeCell).join(",")).join("\r\n") +
    "\r\n"
  );
}
export function template(dataset: Dataset) {
  return csvFile([[...headers[dataset]]]);
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function planImport(dataset: Dataset, text: string, state: SetupState) {
  const csv = parseCsv(text);
  if (!csv.length) throw Error("CSV is empty.");
  const columns = csv[0].map((x) => x.trim()),
    expected = [...headers[dataset]] as string[];
  if (
    columns.length !== expected.length ||
    new Set(columns).size !== columns.length ||
    columns.some((x) => !expected.includes(x))
  )
    throw Error(
      "Headers must match the downloaded template exactly (column order may vary).",
    );
  if (csv.length < 2)
    throw Error("Add at least one data record beneath the headers.");
  const issues: ImportIssue[] = [],
    records: ImportRow[] = [],
    seen = new Set<string>(),
    groups = new Map<string, ImportRow>();
  csv.slice(1).forEach((cells, n) => {
    const record = n + 2;
    try {
      if (cells.length !== columns.length)
        throw Error("Column count does not match the header.");
      const row = Object.fromEntries(
        columns.map((h, i) => [h, unescapeCell(cells[i]).trim()]),
      );
      function required(k: string, max = 150) {
        if (!row[k] || row[k].length > max)
          throw Error(`${k} is required (up to ${max} characters).`);
        return row[k];
      }
      function money(k: string, positive = false) {
        units(row[k]);
        if (positive && units(row[k]) === 0n)
          throw Error(`${k} must be positive.`);
        return row[k];
      }
      function email(k: string) {
        if (
          row[k].length > 254 ||
          (row[k] && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row[k]))
        )
          throw Error(`${k} must be an email address or blank.`);
        return row[k];
      }
      const id = row.id || crypto.randomUUID();
      if (!uuid.test(id))
        throw Error("id must be an exported UUID or blank for a new record.");
      const version = row.version === "" ? 0 : Number(row.version);
      if (
        !/^(0|[1-9][0-9]{0,8})$/.test(row.version || "0") ||
        (!row.id && version !== 0)
      )
        throw Error(
          "Use an exported version for updates; new records use a blank ID and version 0.",
        );
      row.active = row.active.toLowerCase();
      if (row.active !== "true" && row.active !== "false")
        throw Error("active must be true or false.");
      const base: ImportRow = {
        id,
        version,
        active: row.active === "true",
        _row: record,
      };
      let key = "";
      if (dataset === "products") {
        if (!/^[1-9][0-9]{0,6}$/.test(row.size_ml))
          throw Error("size_ml must be positive whole millilitres.");
        Object.assign(base, {
          sku: required("sku", 40).toUpperCase(),
          name: required("name"),
          size_ml: Number(row.size_ml),
          price: money("price", true),
          wholesale_price: row.wholesale_price
            ? money("wholesale_price", true)
            : null,
        });
        key = String(base.sku);
        if (
          state.sales.products.some(
            (p) => p.sku.toUpperCase() === key && p.id !== id,
          )
        )
          throw Error(
            "SKU already exists; use its exported ID/version to update.",
          );
      }
      if (dataset === "customers" || dataset === "suppliers") {
        Object.assign(base, {
          name: required("name"),
          email: email("email"),
          phone: row.phone,
          address: row.address,
        });
        if (row.phone.length > 50 || row.address.length > 500)
          throw Error("Phone/address exceeds its field limit.");
        key = row.name.toLowerCase() + "|" + row.email.toLowerCase();
        const current =
          dataset === "customers"
            ? state.sales.customers
            : state.operations.suppliers;
        if (
          !version &&
          current.some(
            (p) =>
              p.name.trim().toLowerCase() === row.name.toLowerCase() &&
              p.email.trim().toLowerCase() === row.email.toLowerCase(),
          )
        )
          throw Error(
            "Matching name/email exists; use its exported ID/version.",
          );
      }
      if (dataset === "items") {
        if (
          !["raw", "packaging", "finished"].includes(row.kind) ||
          !["kg", "litre", "piece"].includes(row.unit)
        )
          throw Error("Use raw/packaging/finished and kg/litre/piece.");
        Object.assign(base, {
          sku: required("sku", 40).toUpperCase(),
          name: required("name"),
          kind: row.kind,
          unit: row.unit,
          product_sku: row.product_sku.toUpperCase(),
          minimum: money("minimum"),
        });
        key = String(base.sku);
        if (
          state.operations.items.some(
            (p) => p.sku.toUpperCase() === key && p.id !== id,
          )
        )
          throw Error("Stock SKU exists; use its exported ID/version.");
      }
      if (dataset === "staff") {
        Object.assign(base, {
          staff_code: required("staff_code", 40).toUpperCase(),
          name: required("name"),
          position: row.position,
          work_email: email("work_email"),
          work_phone: row.work_phone,
          starts_on: row.starts_on,
        });
        if (row.position.length > 100 || row.work_phone.length > 50)
          throw Error("Position/phone exceeds its field limit.");
        if (
          row.starts_on &&
          (!/^\d{4}-\d{2}-\d{2}$/.test(row.starts_on) ||
            !Number.isFinite(Date.parse(row.starts_on)) ||
            new Date(row.starts_on).toISOString().slice(0, 10) !==
              row.starts_on)
        )
          throw Error("starts_on must be a valid YYYY-MM-DD date or blank.");
        key = String(base.staff_code);
        if (
          state.staff.some(
            (p) => p.staff_code.toUpperCase() === key && p.id !== id,
          )
        )
          throw Error("Staff code exists; use its exported ID/version.");
      }
      if (dataset === "recipes") {
        required("name");
        required("output_sku", 40);
        required("input_sku", 40);
        money("quantity_per_bottle", true);
        key =
          row.id || row.name.toLowerCase() + "|" + row.output_sku.toUpperCase();
        let g = groups.get(key);
        if (g) {
          if (
            g.name !== row.name ||
            g.output_sku !== row.output_sku.toUpperCase() ||
            g.version !== version ||
            g.active !== base.active
          )
            throw Error(
              "Grouped recipe fields must agree on every input record.",
            );
        } else {
          g = {
            ...base,
            name: row.name,
            output_sku: row.output_sku.toUpperCase(),
            inputs: [],
          };
          groups.set(key, g);
          records.push(g);
        }
        const inputs = g.inputs as { input_sku: string; quantity: string }[];
        if (inputs.some((x) => x.input_sku === row.input_sku.toUpperCase()))
          throw Error("Each recipe input SKU must appear once.");
        inputs.push({
          input_sku: row.input_sku.toUpperCase(),
          quantity: row.quantity_per_bottle,
        });
        if (inputs.length > 40)
          throw Error("Use at most 40 inputs per recipe.");
        return;
      }
      if (seen.has(id) || seen.has(dataset + ":" + key))
        throw Error("Duplicate ID or natural key in this file.");
      seen.add(id);
      seen.add(dataset + ":" + key);
      records.push(base);
    } catch (e) {
      issues.push({ record, message: (e as Error).message });
    }
  });
  return { records, issues };
}
export function exportCurrent(dataset: Dataset, s: SetupState) {
  const sku = (id: string) =>
    s.operations.items.find((i) => i.id === id)?.sku ?? "";
  let rows: Record<string, unknown>[] = [];
  if (dataset === "products")
    rows = s.sales.products.map((p) => ({
      ...p,
      wholesale_price: p.wholesale_price ?? "",
    }));
  if (dataset === "customers") rows = s.sales.customers.map((p) => ({ ...p }));
  if (dataset === "suppliers")
    rows = s.operations.suppliers.map((p) => ({ ...p }));
  if (dataset === "staff")
    rows = s.staff.map((p) => ({ ...p, starts_on: p.starts_on ?? "" }));
  if (dataset === "items")
    rows = s.operations.items.map((p) => ({
      ...p,
      product_sku:
        s.sales.products.find((x) => x.id === p.product_id)?.sku ?? "",
    }));
  if (dataset === "recipes")
    rows = s.operations.recipes.flatMap((r) =>
      r.inputs.map((i) => ({
        id: r.id,
        version: r.version,
        name: r.name,
        active: r.active,
        output_sku: sku(r.output_item),
        input_sku: sku(i.item_id),
        quantity_per_bottle: i.quantity,
      })),
    );
  return csvFile([
    [...headers[dataset]],
    ...rows.map((r) => headers[dataset].map((k) => String(r[k] ?? ""))),
  ]);
}
