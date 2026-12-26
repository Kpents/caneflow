import type { SupabaseClient } from "@supabase/supabase-js";
import {
  units,
  type LedgerState,
  type JournalDraft,
  type AccountType,
} from "./ledger";
export type WorkspaceRole =
  "administrator" | "accountant" | "sales" | "inventory" | "production";
export interface CompanyAccess {
  id: string;
  name: string;
  role: WorkspaceRole;
  environment: "development" | "production";
}
export interface AccountingConnection {
  company: CompanyAccess;
  read(): Promise<LedgerState>;
  post(draft: JournalDraft): Promise<void>;
  reverse(id: string, key: string, date: string, reason: string): Promise<void>;
  lock(id: string, locked: boolean, reason: string): Promise<void>;
  addAccount(code: string, name: string, kind: AccountType): Promise<void>;
  addPeriod(name: string, start: string, end: string): Promise<void>;
}
const roles: WorkspaceRole[] = [
  "administrator",
  "accountant",
  "sales",
  "inventory",
  "production",
];
const accountKinds: AccountType[] = [
  "Asset",
  "Liability",
  "Equity",
  "Revenue",
  "Expense",
];
export async function loadCompanies(
  client: SupabaseClient,
): Promise<CompanyAccess[]> {
  const { data, error } = await client
    .from("memberships")
    .select("company_id,role,companies(id,name,environment)")
    .order("company_id");
  if (error) throw new Error("Could not load company access. Please retry.");
  return (data ?? []).map((row) => {
    const company = Array.isArray(row.companies)
      ? row.companies[0]
      : row.companies;
    if (!company || !roles.includes(row.role))
      throw new Error("Invalid company access response.");
    return {
      id: company.id,
      name: company.name,
      environment: company.environment,
      role: row.role,
    };
  });
}
export function parseSnapshot(value: unknown): LedgerState {
  if (!value || typeof value !== "object")
    throw new Error("Invalid ledger response.");
  const state = value as LedgerState;
  if (
    !Array.isArray(state.accounts) ||
    !Array.isArray(state.journals) ||
    !Array.isArray(state.periods) ||
    !Array.isArray(state.audit)
  )
    throw new Error("Incomplete ledger response.");
  if (
    state.accounts.some(
      (a) =>
        !a.id ||
        !a.code ||
        !accountKinds.includes(a.type) ||
        typeof a.active !== "boolean",
    )
  )
    throw new Error("Invalid account response.");
  for (const j of state.journals) {
    if (
      !j.id ||
      !j.key ||
      !j.reference ||
      !/^\d{4}-\d{2}-\d{2}$/.test(j.date) ||
      !Array.isArray(j.lines) ||
      j.lines.length < 2
    )
      throw new Error("Invalid journal response.");
    let debit = 0n,
      credit = 0n;
    for (const l of j.lines) {
      if (typeof l.debit !== "string" || typeof l.credit !== "string")
        throw new Error("The server must return monetary amounts as strings.");
      debit += units(l.debit);
      credit += units(l.credit);
    }
    if (debit !== credit)
      throw new Error("Ledger response contains an unbalanced journal.");
  }
  return state;
}
function friendlyError(error: { message: string; code?: string }) {
  if (error.code === "23505")
    return "This reference or record already exists. Refresh before retrying.";
  if (/not authorized/i.test(error.message))
    return "Your current role does not permit this action. Refresh your workspace access.";
  if (/open fiscal period/i.test(error.message))
    return "This posting date requires an open fiscal period.";
  if (/balance/i.test(error.message)) return "Debits and credits must balance.";
  if (/overlap/i.test(error.message)) return "Fiscal periods cannot overlap.";
  if (/Idempotency/i.test(error.message))
    return "This posting key belongs to another request. Refresh and review before retrying.";
  return "The server rejected this action. Check the values and permissions, then retry.";
}
export function connectAccounting(
  client: SupabaseClient,
  company: CompanyAccess,
): AccountingConnection {
  async function command(name: string, parameters: Record<string, unknown>) {
    const { error } = await client.rpc(name, {
      p_company: company.id,
      ...parameters,
    });
    if (error) throw new Error(friendlyError(error));
  }
  return {
    company,
    async read() {
      const { data, error } = await client.rpc("accounting_snapshot", {
        p_company: company.id,
      });
      if (error) throw new Error(friendlyError(error));
      return parseSnapshot(data);
    },
    post: (draft) =>
      command("post_journal", {
        p_key: draft.key,
        p_date: draft.date,
        p_reference: draft.reference,
        p_description: draft.description,
        p_lines: draft.lines.map((l) => ({
          account_id: l.accountId,
          debit: l.debit,
          credit: l.credit,
        })),
      }),
    reverse: (id, key, date, reason) =>
      command("reverse_journal", {
        p_journal: id,
        p_key: key,
        p_date: date,
        p_reason: reason,
      }),
    lock: (id, locked, reason) =>
      command("set_period_lock", {
        p_period: id,
        p_locked: locked,
        p_reason: reason,
      }),
    addAccount: (code, name, kind) =>
      command("create_account", { p_code: code, p_name: name, p_kind: kind }),
    addPeriod: (name, start, end) =>
      command("create_fiscal_period", {
        p_name: name,
        p_start: start,
        p_end: end,
      }),
  };
}
