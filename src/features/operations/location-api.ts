import type { SupabaseClient } from "@supabase/supabase-js";
import type { StorageLocation } from "./LocationPicker";
import type { Lot, StockItem, Operation } from "./model";
export interface LocationState {
  locations: StorageLocation[];
  lots: Lot[];
  items: StockItem[];
  transfers: Operation[];
}
export function connectLocations(client: SupabaseClient, company: string) {
  return {
    async read(): Promise<LocationState> {
      const { data, error } = await client.rpc("location_snapshot", {
        p_company: company,
      });
      if (error) throw Error(error.message);
      if (
        !data ||
        !["locations", "lots", "items", "transfers"].every((k) =>
          Array.isArray(data[k]),
        )
      )
        throw Error("Incomplete storage response.");
      return data;
    },
    async command(key: string, command: Record<string, unknown>) {
      const { data, error } = await client.rpc("location_command", {
        p_company: company,
        p_key: key,
        p_command: command,
      });
      if (error) throw Error(error.message);
      return data as string;
    },
  };
}
export type LocationConnection = ReturnType<typeof connectLocations>;
