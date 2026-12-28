import { it, expect } from "vitest";
import {
  parseCsv,
  csvFile,
  template,
  planImport,
  exportCurrent,
  type SetupState,
} from "../src/features/setup/import";
const empty = (): SetupState => ({
  sales: {
    products: [],
    customers: [],
    invoices: [],
    receipts: [],
    settings: null,
    accounts: [],
  },
  operations: {
    suppliers: [],
    items: [],
    lots: [],
    recipes: [],
    events: [],
    settings: null,
    accounts: [],
    products: [],
  },
  staff: [],
  imports: [],
  checks: {
    company_profile: false,
    open_periods: 0,
    opening_events: 0,
    individual_access: 1,
  },
});
it("parses UTF-8 CSV quotes, embedded newlines, BOM, CRLF and trailing blank records", () => {
  expect(
    parseCsv(
      '\uFEFFname,address\r\n"Synthetic, buyer","Line 1\nLine ""two"""\r\n\r\n',
    ),
  ).toEqual([
    ["name", "address"],
    ["Synthetic, buyer", 'Line 1\nLine "two"'],
  ]);
  expect(() => parseCsv('a,b\n"unterminated')).toThrow(/unclosed/);
  expect(() => parseCsv('a,b\nx"y,z')).toThrow(/Quotes/);
  expect(() => parseCsv('a,b\n"x"wrong,z')).toThrow(/Unexpected/);
  expect(() => parseCsv("a\n\0")).toThrow(/control/);
  expect(() => parseCsv("a\n" + "x\n".repeat(201))).toThrow(/200/);
  expect(() => parseCsv("x".repeat(512001))).toThrow(/500 KB/);
});
it("keeps exact prices and literal spreadsheet text through export/edit round trips", () => {
  const s = empty();
  s.sales.customers.push({
    id: "77777777-0000-4000-8000-000000000001",
    version: 2,
    name: "=Synthetic()",
    email: "",
    phone: "+23300123",
    address: "'Synthetic\naddress",
    active: true,
  });
  const file = exportCurrent("customers", s);
  expect(file).toContain("'=Synthetic()");
  expect(file).toContain("'+23300123");
  const p = planImport("customers", file, s);
  expect(p.issues).toEqual([]);
  expect(p.records[0]).toMatchObject({ ...s.sales.customers[0], _row: 2 });
  const product = planImport(
    "products",
    csvFile([
      [
        "id",
        "version",
        "sku",
        "name",
        "size_ml",
        "price",
        "wholesale_price",
        "active",
      ],
      [
        "",
        "0",
        "SYN",
        "Synthetic",
        "250",
        "9999999999999999.1234",
        "",
        "false",
      ],
    ]),
    empty(),
  );
  expect(product.records[0].price).toBe("9999999999999999.1234");
  expect(product.records[0].wholesale_price).toBe(null);
});
it("collects row errors and requires strict headers, booleans, versions and decimals", () => {
  expect(() => planImport("products", template("products"), empty())).toThrow(
    /at least one/,
  );
  expect(() =>
    planImport("staff", "name,salary\nSynthetic,10", empty()),
  ).toThrow(/Headers/);
  const h = [
      "id",
      "version",
      "sku",
      "name",
      "size_ml",
      "price",
      "wholesale_price",
      "active",
    ],
    p = planImport(
      "products",
      csvFile([
        h,
        ["", "1", "A", "Synthetic", "250", "20", "", "true"],
        ["", "0", "B", "Synthetic", "250", "2e1", "", "true"],
        ["", "0", "C", "Synthetic", "250", "20", "", "yes"],
      ]),
      empty(),
    );
  expect(p.issues).toHaveLength(3);
  expect(p.records).toHaveLength(0);
  expect(p.issues.map((i) => i.record)).toEqual([2, 3, 4]);
  const duplicate = planImport(
    "products",
    csvFile([
      h,
      ["", "0", "A", "Synthetic", "250", "20", "", "false"],
      ["", "0", "A", "Synthetic", "250", "20", "", "false"],
    ]),
    empty(),
  );
  expect(duplicate.issues[0].message).toMatch(/Duplicate/);
});
it("groups recipe ingredients without replacing historical identity and rejects conflicting fields", () => {
  const h = [
    "id",
    "version",
    "name",
    "output_sku",
    "input_sku",
    "quantity_per_bottle",
    "active",
  ];
  let p = planImport(
    "recipes",
    csvFile([
      h,
      ["", "0", "Synthetic", "FIN", "RAW", "0.25", "true"],
      ["", "0", "Synthetic", "FIN", "PACK", "1", "true"],
    ]),
    empty(),
  );
  expect(p.issues).toEqual([]);
  expect(p.records).toHaveLength(1);
  expect(p.records[0].inputs).toEqual([
    { input_sku: "RAW", quantity: "0.25" },
    { input_sku: "PACK", quantity: "1" },
  ]);
  p = planImport(
    "recipes",
    csvFile([
      h,
      ["", "0", "Synthetic", "FIN", "RAW", "0.25", "true"],
      ["", "0", "Synthetic", "FIN", "RAW", "1", "true"],
    ]),
    empty(),
  );
  expect(p.issues[0].message).toMatch(/once/);
});
it("requires explicit IDs for existing keys and valid staff dates without importing payroll or access roles", () => {
  const s = empty();
  s.staff.push({
    id: "77777777-0000-4000-8000-000000000003",
    version: 1,
    staff_code: "SYN",
    name: "Synthetic",
    position: "",
    work_email: "",
    work_phone: "",
    starts_on: null,
    active: true,
  });
  const h = [
    "id",
    "version",
    "staff_code",
    "name",
    "position",
    "work_email",
    "work_phone",
    "starts_on",
    "active",
  ];
  let p = planImport(
    "staff",
    csvFile([h, ["", "0", "SYN", "Synthetic", "", "", "", "", "true"]]),
    s,
  );
  expect(p.issues[0].message).toMatch(/Staff code exists/);
  p = planImport(
    "staff",
    csvFile([
      h,
      ["", "0", "NEW", "Synthetic", "", "", "", "2026-02-30", "true"],
    ]),
    s,
  );
  expect(p.issues[0].message).toMatch(/valid/);
  const uppercase = planImport(
    "staff",
    csvFile([h, ["", "0", "NEW", "Synthetic", "", "", "", "", "TRUE"]]),
    empty(),
  );
  expect(uppercase.issues).toEqual([]);
  expect(uppercase.records[0].active).toBe(true);
  p = planImport("staff", exportCurrent("staff", s), s);
  expect(p.issues).toEqual([]);
  expect(p.records[0]).toMatchObject({
    id: s.staff[0].id,
    version: 1,
    starts_on: "",
  });
});
