import type { SupabaseClient } from "@supabase/supabase-js";
import type { Lot, StockItem } from "./model";
export interface CountLine {
  lot_id: string;
  item_id: string;
  code: string;
  location_id?: string | null;
  expiry: string | null;
  expected_remaining: string;
  expected_value?: string;
  counted: string;
  adjustment?: string;
  cost?: string;
  unit_cost?: string | null;
}
export interface StockCount {
  id: string;
  reference: string;
  date: string;
  notes: string;
  lines: CountLine[];
  state: "draft" | "submitted" | "posted" | "cancelled" | "reversed";
  version: number;
  reported_by: string;
  submitted_by: string | null;
  reviewed_by: string | null;
  review_note: string | null;
  corrected_by?: string | null;
  correction_note?: string | null;
  corrected_at?: string | null;
  event_id: string | null;
}
export interface CountState {
  locations?: import("./LocationPicker").StorageLocation[];
  counts: StockCount[];
  lots: Lot[];
  items: StockItem[];
  accounts: { id: string; code: string; name: string; kind: string }[];
  actor_id: string;
  settings: { variance_account: string } | null;
}
export function connectCounts(client: SupabaseClient, company: string) {
  return {
    async read(): Promise<CountState> {
      const { data, error } = await client.rpc("count_snapshot", {
        p_company: company,
      });
      if (error) throw Error(error.message);
      if (
        !data ||
        !["counts", "lots", "items", "accounts"].every((k) =>
          Array.isArray(data[k]),
        ) ||
        typeof data.actor_id !== "string"
      )
        throw Error("Incomplete stock count response.");
      return data;
    },
    async command(key: string, command: Record<string, unknown>) {
      const { data, error } = await client.rpc("count_command", {
        p_company: company,
        p_key: key,
        p_command: command,
      });
      if (error) throw Error(error.message);
      return data as string;
    },
  };
}
export type CountConnection = ReturnType<typeof connectCounts>;
