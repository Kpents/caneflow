import type { SupabaseClient } from "@supabase/supabase-js";
import { units } from "../accounting/ledger";
export type DocumentKind =
  "quotation" | "purchase_order" | "production_order" | "budget";
export interface PlanningLine {
  key?: string;
  product_id?: string;
  item_id?: string;
  account_id?: string;
  name?: string;
  kind?: string;
  quantity?: string;
  unit_price?: string;
  unit_cost?: string;
  amount?: string;
  lot?: string;
  expiry?: string;
}
export interface PlanningDocument {
  id: string;
  kind: DocumentKind;
  pricing?: "retail" | "wholesale";
  reference: string;
  date: string;
  valid_until: string;
  party_id: string | null;
  party_snapshot: { name: string } | null;
  recipe_id: string | null;
  recipe_snapshot: {
    version: number;
    inputs: { item_id: string; quantity: string }[];
  } | null;
  quantity: string | null;
  lines: PlanningLine[];
  total: string | null;
  notes: string;
  state: "draft" | "issued" | "converted" | "cancelled";
  version: number;
  converted_id: string | null;
}
export function connectPlanning(client: SupabaseClient, company: string) {
  return {
    async read(): Promise<PlanningDocument[]> {
      const { data, error } = await client.rpc("planning_snapshot", {
        p_company: company,
      });
      if (error) throw new Error(error.message);
      if (!Array.isArray(data)) throw new Error("Incomplete planning response");
      for (const d of data) {
        if (d.total !== null) units(d.total);
        if (d.quantity !== null) units(d.quantity);
      }
      return data;
    },
    async command(key: string, command: Record<string, unknown>) {
      const { data, error } = await client.rpc("planning_command", {
        p_company: company,
        p_key: key,
        p_command: command,
      });
      if (error) throw new Error(error.message);
      return data as string;
    },
  };
}
export type PlanningConnection = ReturnType<typeof connectPlanning>;
