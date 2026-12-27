import type { SupabaseClient } from "@supabase/supabase-js";
export interface Profile {
  legal_name: string;
  address: string;
  phone: string;
  email: string;
  registration_number: string;
  tax_status: string;
  version: number;
}
export interface StatementRow {
  id: string;
  date: string;
  description: string;
  amount: string;
  line_id: string;
}
export interface Reconciliation {
  id: string;
  account_id: string;
  reference: string;
  starts_on: string;
  ends_on: string;
  opening: string;
  closing: string;
  rows: StatementRow[];
  version: number;
  state: "draft" | "finalized";
  book_closing: string | null;
  book_changed: boolean;
}
export interface BankLine {
  id: string;
  account_id: string;
  date: string;
  reference: string;
  description: string;
  amount: string;
}
export interface LaunchState {
  profile: Profile | null;
  reconciliations: Reconciliation[];
  lines: BankLine[];
}
export const emptyProfile: Profile = {
  legal_name: "",
  address: "",
  phone: "",
  email: "",
  registration_number: "",
  tax_status: "unconfirmed",
  version: 1,
};
export function signedUnits(value: string): bigint {
  if (!/^-?(0|[1-9]\d{0,15})(\.\d{1,4})?$/.test(value))
    throw new Error("Use a signed decimal with up to four places.");
  const [w, f = ""] = value.replace("-", "").split(".");
  return (
    (BigInt(w) * 10000n + BigInt(f.padEnd(4, "0"))) *
    (value.startsWith("-") ? -1n : 1n)
  );
}
export function connectLaunch(client: SupabaseClient, companyId: string) {
  return {
    async read(): Promise<LaunchState> {
      const { data, error } = await client.rpc("launch_snapshot", {
        p_company: companyId,
      });
      if (error) throw new Error(error.message);
      if (
        !data ||
        !Array.isArray(data.reconciliations) ||
        !Array.isArray(data.lines)
      )
        throw new Error("Incomplete finance response");
      for (const l of data.lines) signedUnits(l.amount);
      for (const r of data.reconciliations) {
        signedUnits(r.opening);
        signedUnits(r.closing);
        for (const row of r.rows) signedUnits(row.amount);
      }
      return data;
    },
    async command(key: string, command: Record<string, unknown>) {
      const { data, error } = await client.rpc("launch_command", {
        p_company: companyId,
        p_key: key,
        p_command: command,
      });
      if (error) throw new Error(error.message);
      return data as string;
    },
  };
}
export type LaunchConnection = ReturnType<typeof connectLaunch>;
