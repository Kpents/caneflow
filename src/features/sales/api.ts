import type { SupabaseClient } from "@supabase/supabase-js";
import { parseSales } from "./model";
export function connectSales(client: SupabaseClient, companyId: string) {
  return {
    async read() {
      const { data, error } = await client.rpc("sales_snapshot", {
        p_company: companyId,
      });
      if (error) throw new Error(error.message);
      return parseSales(data);
    },
    async workflow(key: string, command: Record<string, unknown>) {
      const { data, error } = await client.rpc("sales_extra_command", {
        p_company: companyId,
        p_key: key,
        p_command: command,
      });
      if (error) throw new Error(error.message);
      return data as string;
    },
    async returnCommand(key: string, command: Record<string, unknown>) {
      const { data, error } = await client.rpc("return_command", {
        p_company: companyId,
        p_key: key,
        p_command: command,
      });
      if (error) throw new Error(error.message);
      return data as string;
    },
    async command(key: string, command: Record<string, unknown>) {
      const { data, error } = await client.rpc("sales_command", {
        p_company: companyId,
        p_key: key,
        p_command: command,
      });
      if (error)
        throw new Error(
          error.code === "23505"
            ? "This SKU, reference or identifier already exists. Refresh and review."
            : error.message,
        );
      return data as string;
    },
  };
}
export type SalesConnection = ReturnType<typeof connectSales>;
