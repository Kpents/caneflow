import type { SupabaseClient } from "@supabase/supabase-js";
export interface MeasuredInput {
  item_id: string;
  name: string;
  sku: string;
  kind?: string;
  unit: string;
  quantity: string;
}
export interface MeasuredBatch {
  id: string;
  reference: string;
  date: string;
  reversed: boolean;
  reversed_on: string | null;
  inputs: MeasuredInput[];
}
export interface Measurement {
  id: string;
  batch_id: string;
  version: number;
  previous_id: string | null;
  state: "recorded" | "withdrawn";
  batch_reference: string;
  batch_date: string;
  cane_inputs: MeasuredInput[];
  cane_kg: string;
  extracted_litres: string;
  started_at: string;
  ended_at: string;
  duration_seconds: number;
  reason: string;
  recorded_by: string;
  recorded_at: string;
}
export interface MeasurementState {
  batches: MeasuredBatch[];
  measurements: Measurement[];
}
export function connectMeasurements(client: SupabaseClient, company: string) {
  return {
    async read(): Promise<MeasurementState> {
      const { data, error } = await client.rpc("measurement_snapshot", {
        p_company: company,
      });
      if (error) throw Error(error.message);
      if (
        !data ||
        !Array.isArray(data.batches) ||
        !Array.isArray(data.measurements)
      )
        throw Error("Incomplete measurement response.");
      return data;
    },
    async command(key: string, command: Record<string, unknown>) {
      const { data, error } = await client.rpc("measurement_command", {
        p_company: company,
        p_key: key,
        p_command: command,
      });
      if (error) throw Error(error.message);
      return data as string;
    },
  };
}
export type MeasurementConnection = ReturnType<typeof connectMeasurements>;
