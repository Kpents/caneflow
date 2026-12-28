import { decimal, units } from "../accounting/ledger";
export interface Customer {
  id: string;
  name: string;
  email: string;
  phone: string;
  address: string;
  active: boolean;
  version: number;
}
export interface Product {
  id: string;
  sku: string;
  name: string;
  size_ml: number;
  price: string;
  wholesale_price?: string | null;
  active: boolean;
  source: string;
  version: number;
}
export interface InvoiceLine {
  product_id: string;
  sku: string;
  name: string;
  size_ml: number;
  quantity: string;
  price: string;
  total: string;
}
export interface Invoice {
  id: string;
  customer_id: string;
  invoice_date: string;
  due_date: string;
  notes: string;
  lines: InvoiceLine[];
  total: string;
  paid: string;
  credited?: string;
  pricing?: "retail" | "wholesale";
  customer_snapshot: Customer;
  state: "draft" | "posted" | "cancelled";
  number: string | null;
  journal_id: string | null;
  version: number;
}
export interface Receipt {
  id: string;
  invoice_id: string;
  amount: string;
  receipt_date: string;
  method: string;
  reference: string;
  reversal_id: string | null;
}
export interface Settings {
  receivable: string;
  revenue: string;
  cash: string;
  bank: string;
  mobile_money: string;
}
export interface CreditNote {
  id: string;
  invoice_id: string;
  date: string;
  reference: string;
  reason: string;
  amount: string;
  journal_id: string;
  reversal_id: string | null;
}
export interface Checkout {
  id: string;
  invoice_id: string;
  receipt_id: string;
  date: string;
  method: string;
  tendered: string;
  change: string;
  reference: string;
  cashier: string;
}
export interface SalesSchedule {
  id: string;
  name: string;
  customer_id: string;
  pricing: "retail" | "wholesale";
  lines: { product_id: string; quantity: string }[];
  starts_on: string;
  next_date: string;
  ends_on: string | null;
  interval_months: number;
  anchor_day: number;
  terms_days: number;
  active: boolean;
  version: number;
}
export interface ScheduleOccurrence {
  schedule_id: string;
  date: string;
  invoice_id: string;
}
export function outstanding(i: Invoice) {
  return units(i.total) - units(i.paid) - units(i.credited ?? "0");
}
export interface SalesState {
  credits?: CreditNote[];
  checkouts?: Checkout[];
  schedules?: SalesSchedule[];
  occurrences?: ScheduleOccurrence[];
  inventory_enabled?: boolean;
  customers: Customer[];
  products: Product[];
  invoices: Invoice[];
  receipts: Receipt[];
  settings: Settings | null;
  accounts: { id: string; code: string; name: string; kind: string }[];
}
export function lineTotal(price: string, quantity: string) {
  if (!/^[1-9]\d{0,5}$/.test(quantity))
    throw new Error("Use whole bottle quantities from 1 to 999999.");
  const total = units(price) * BigInt(quantity);
  const result = decimal(total);
  units(result);
  return result;
}
export function parseSales(value: unknown): SalesState {
  if (!value || typeof value !== "object")
    throw new Error("Invalid sales response.");
  const s = value as SalesState;
  for (const key of [
    "customers",
    "products",
    "invoices",
    "receipts",
    "accounts",
  ] as const)
    if (!Array.isArray(s[key])) throw new Error("Incomplete sales response.");
  for (const p of s.products) {
    if (typeof p.price !== "string")
      throw new Error("Prices must be decimal strings.");
    units(p.price);
    if (p.wholesale_price != null) units(p.wholesale_price);
  }
  for (const i of s.invoices) {
    if (
      typeof i.total !== "string" ||
      typeof i.paid !== "string" ||
      !Array.isArray(i.lines)
    )
      throw new Error("Invalid invoice response.");
    let total = 0n;
    for (const l of i.lines) {
      if (
        typeof l.price !== "string" ||
        typeof l.total !== "string" ||
        lineTotal(l.price, l.quantity) !== decimal(units(l.total))
      )
        throw new Error("Invalid invoice line.");
      total += units(l.total);
    }
    if (
      total !== units(i.total) ||
      units(i.paid) + units(i.credited ?? "0") > total
    )
      throw new Error("Invalid invoice totals.");
  }
  for (const r of s.receipts) {
    if (typeof r.amount !== "string")
      throw new Error("Receipts must be decimal strings.");
    units(r.amount);
  }
  for (const c of s.credits ?? []) units(c.amount);
  for (const c of s.checkouts ?? []) {
    units(c.tendered);
    units(c.change);
  }
  return s;
}
