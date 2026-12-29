import { units, decimal, type LedgerState } from "../accounting/ledger";
import type { SalesState } from "../sales/model";
export interface Supplier {
  id: string;
  name: string;
  phone: string;
  email: string;
  address: string;
  active: boolean;
  version: number;
}
export interface StockItem {
  id: string;
  sku: string;
  name: string;
  kind: "raw" | "packaging" | "finished";
  unit: "kg" | "litre" | "piece";
  product_id: string | null;
  minimum: string;
  on_hand: string;
  active: boolean;
  version: number;
}
export interface Lot {
  id: string;
  item_id: string;
  event_id: string;
  location_id?: string | null;
  source_lot_id?: string | null;
  code: string;
  received_on: string;
  expires_on: string | null;
  quantity: string;
  remaining: string;
  value: string | null;
  remaining_value: string | null;
}
export interface Recipe {
  id: string;
  name: string;
  output_item: string;
  inputs: { item_id: string; quantity: string }[];
  active: boolean;
  version: number;
}
export interface Operation {
  id: string;
  kind: string;
  reference: string;
  date: string;
  due_date: string | null;
  supplier_id: string | null;
  document_id: string | null;
  amount: string | null;
  paid: string | null;
  detail: {
    notes?: string;
    method?: string;
    inbound?: {
      item_id: string;
      quantity: string;
      cost?: string;
      lot?: string;
      expiry?: string;
    }[];
    [key: string]: unknown;
  };
  journal_id: string | null;
  transfer_reversed_on?: string | null;
  transfer_correction_reason?: string | null;
  reversal_id: string | null;
}
export const mappingKinds = {
  raw: "Asset",
  packaging: "Asset",
  finished: "Asset",
  payable: "Liability",
  cogs: "Expense",
  waste: "Expense",
  opening: "Equity",
} as const;
export type OpsSettings = Record<keyof typeof mappingKinds, string>;
export interface OperationsState {
  locations?: import("./LocationPicker").StorageLocation[];
  suppliers: Supplier[];
  items: StockItem[];
  lots: Lot[];
  recipes: Recipe[];
  events: Operation[];
  settings: OpsSettings | null;
  accounts: { id: string; code: string; name: string; kind: string }[];
  products: { id: string; name: string; sku: string; size_ml: number }[];
}
export interface BusinessState {
  cashFlowReviews?: import("./cash-flow").CashReview[];
  ledger: LedgerState;
  sales: SalesState;
  operations: OperationsState;
}
export function parseOperations(value: unknown): OperationsState {
  if (!value || typeof value !== "object")
    throw new Error("Invalid operations response.");
  const s = value as OperationsState;
  for (const k of [
    "suppliers",
    "items",
    "lots",
    "recipes",
    "events",
    "accounts",
    "products",
  ] as const)
    if (!Array.isArray(s[k]))
      throw new Error("Incomplete operations response.");
  for (const i of s.items) {
    if (typeof i.minimum !== "string" || typeof i.on_hand !== "string")
      throw new Error("Stock quantities must be decimal strings.");
    units(i.minimum);
    units(i.on_hand);
  }
  for (const l of s.lots) {
    if (typeof l.remaining !== "string" || typeof l.quantity !== "string")
      throw new Error("Lot quantities must be decimal strings.");
    if (units(l.remaining) > units(l.quantity))
      throw new Error("Invalid stock balance.");
    for (const x of [l.value, l.remaining_value])
      if (x !== null) {
        if (typeof x !== "string")
          throw new Error("Costs must be decimal strings.");
        units(x);
      }
  }
  for (const e of s.events)
    for (const x of [e.amount, e.paid])
      if (x !== null) {
        if (typeof x !== "string")
          throw new Error("Amounts must be decimal strings.");
        units(x);
      }
  return s;
}
export function multiplyQuantity(quantity: string, output: string) {
  const q = units(quantity) * units(output);
  if (q % 10000n !== 0n)
    throw new Error(
      "Recipe result needs more than four decimals; enter actual consumption.",
    );
  return decimal(q / 10000n);
}
export function perUnitCost(total: string, quantity: string) {
  const q = units(quantity);
  if (q <= 0n) throw new Error("Positive output required.");
  return decimal((units(total) * 10000n + q / 2n) / q);
}
export function summarize(b: BusinessState) {
  const balances = new Map<string, bigint>();
  for (const j of b.ledger.journals)
    for (const l of j.lines)
      balances.set(
        l.accountId,
        (balances.get(l.accountId) ?? 0n) + units(l.debit) - units(l.credit),
      );
  let revenue = 0n,
    expenses = 0n,
    assets = 0n,
    liabilities = 0n,
    equity = 0n;
  for (const a of b.ledger.accounts) {
    const n = balances.get(a.id) ?? 0n;
    if (a.type === "Revenue") revenue -= n;
    else if (a.type === "Expense") expenses += n;
    else if (a.type === "Asset") assets += n;
    else if (a.type === "Liability") liabilities -= n;
    else if (a.type === "Equity") equity -= n;
  }
  const profit = revenue - expenses;
  const ar = b.sales.invoices
    .filter((i) => i.state === "posted")
    .reduce(
      (s, i) => s + units(i.total) - units(i.paid) - units(i.credited ?? "0"),
      0n,
    );
  const bills = b.operations.events.filter(
    (e) => ["purchase", "expense"].includes(e.kind) && !e.reversal_id,
  );
  const ap = bills.reduce(
    (s, e) => s + units(e.amount ?? "0") - units(e.paid ?? "0"),
    0n,
  );
  const stockValue = b.operations.lots.reduce(
    (s, l) => s + units(l.remaining_value ?? "0"),
    0n,
  );
  const settings = b.operations.settings;
  const stockLedger = settings
    ? ["raw", "packaging", "finished"].reduce(
        (s, k) => s + (balances.get(settings[k as keyof OpsSettings]) ?? 0n),
        0n,
      )
    : null;
  const cogs = settings ? (balances.get(settings.cogs) ?? 0n) : null;
  return {
    balances,
    revenue,
    expenses,
    assets,
    liabilities,
    equity,
    profit,
    ar,
    ap,
    stockValue,
    stockLedger,
    cogs,
    balanceDifference: assets - liabilities - equity - profit,
    bills,
  };
}
