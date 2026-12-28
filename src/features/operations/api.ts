import type { SupabaseClient } from "@supabase/supabase-js";
import { parseOperations, type BusinessState } from "./model";
import { parseSnapshot } from "../accounting/api";
import { parseSales } from "../sales/model";
export function connectOperations(client: SupabaseClient, companyId: string) {
  return {
    async read() {
      const { data, error } = await client.rpc("operation_snapshot", {
        p_company: companyId,
      });
      if (error) throw new Error(error.message);
      return parseOperations(data);
    },
    async reviewCashFlow(key: string, command: Record<string, unknown>) {
      const { data, error } = await client.rpc("review_cash_flow", {
        p_company: companyId,
        p_key: key,
        p_command: command,
      });
      if (error) throw new Error(error.message);
      return data as string;
    },
    async business(): Promise<BusinessState> {
      const { data, error } = await client.rpc("business_snapshot", {
        p_company: companyId,
      });
      if (error) throw new Error(error.message);
      return {
        cashFlowReviews: data.cashFlowReviews ?? [],
        ledger: parseSnapshot(data.ledger),
        sales: parseSales(data.sales),
        operations: parseOperations(data.operations),
      };
    },
    async command(key: string, command: Record<string, unknown>) {
      const { data, error } = await client.rpc("operation_command", {
        p_company: companyId,
        p_key: key,
        p_command: command,
      });
      if (error)
        throw new Error(
          error.code === "23505"
            ? "This SKU, reference or batch code already exists. Reload and review."
            : error.message,
        );
      return data as string;
    },
  };
}
export type OperationsConnection = ReturnType<typeof connectOperations>;
