import type { SupabaseClient } from "@supabase/supabase-js";
import type { OperationsState, Recipe } from "./model";
export interface WipJob {
  id: string;
  reference: string;
  date: string;
  state: "open" | "completed" | "cancelled" | "scrapped";
  version: number;
  recipe_snapshot: Recipe;
  inputs: { item_id: string; quantity: string }[];
  planned_quantity: number;
  output_item: string;
  location_id: string | null;
  completion_event_id: string | null;
  cost: string | null;
  notes: string;
}
export interface CostPool {
  id: string;
  expense_id: string;
  expense_reference: string;
  category: string;
  total_minutes: number;
  used_minutes: number;
  total_cost: string;
  allocated: string;
}
export interface WipAllocation {
  id: string;
  job_id: string;
  pool_id: string;
  date: string;
  minutes: string;
  amount: string;
  reversal_id: string | null;
  notes: string;
}
export interface WipState {
  operations: OperationsState;
  configured: boolean;
  settings: { wip_account: string; version: number } | null;
  control: { expected: string; ledger: string; difference: string } | null;
  jobs: WipJob[];
  pools: CostPool[];
  allocations: WipAllocation[];
}
export function connectWip(client: SupabaseClient, company: string) {
  return {
    async read(): Promise<WipState> {
      const { data, error } = await client.rpc("wip_snapshot", {
        p_company: company,
      });
      if (error) throw Error(error.message);
      if (
        !data ||
        !Array.isArray(data.jobs) ||
        !Array.isArray(data.pools) ||
        !data.operations
      )
        throw Error("Incomplete WIP response.");
      return data;
    },
    async command(key: string, command: Record<string, unknown>) {
      const { data, error } = await client.rpc("wip_command", {
        p_company: company,
        p_key: key,
        p_command: command,
      });
      if (error) throw Error(error.message);
      return data as string;
    },
  };
}
