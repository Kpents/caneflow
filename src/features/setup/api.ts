import type { SupabaseClient } from "@supabase/supabase-js";
import { parseSales } from "../sales/model";
import { parseOperations } from "../operations/model";
import type { SetupState } from "./import";
export function connectSetup(client: SupabaseClient, company: string) {
  return {
    async read(): Promise<SetupState> {
      const { data, error } = await client.rpc("setup_snapshot", {
        p_company: company,
      });
      if (error) throw Error(error.message);
      if (
        !data ||
        !Array.isArray(data.staff) ||
        !Array.isArray(data.imports) ||
        !data.checks
      )
        throw Error("Incomplete setup response.");
      return {
        ...data,
        sales: parseSales(data.sales),
        operations: parseOperations(data.operations),
      };
    },
    async import(
      key: string,
      command: Record<string, unknown>,
      preview: boolean,
    ): Promise<{
      valid?: boolean;
      issues?: { record: number; message: string }[];
      records?: number;
      id?: string;
      replayed?: boolean;
    }> {
      const { data, error } = await client.rpc("setup_import", {
        p_company: company,
        p_key: key,
        p_command: command,
        p_preview: preview,
      });
      if (error) throw Error(error.message);
      return data;
    },
  };
}
export type SetupConnection = ReturnType<typeof connectSetup>;
