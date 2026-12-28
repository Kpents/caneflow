import type { SupabaseClient } from "@supabase/supabase-js";
export interface AcceptanceCase {
  key: string;
  title: string;
  role: string;
  kind: string;
  view: string;
  steps: string;
  expected: string;
}
export interface AcceptanceRun {
  id: string;
  title: string;
  build: string;
  test_from: string;
  state: "open" | "accepted" | "rejected";
  version: number;
  created_at: string;
  closed_at: string | null;
  close_note?: string;
  signoff_checks?: Record<string, unknown>;
}
export interface AcceptanceResult {
  id: string;
  case_key: string;
  attempt: number;
  outcome: "passed" | "failed" | "blocked";
  tester_id: string;
  tester_role: string;
  device_kind: string;
  device: string;
  build: string;
  notes: string;
  evidence_id: string | null;
  evidence: Record<string, unknown>;
  created_at: string;
}
export interface AcceptanceIssue {
  id: string;
  case_key: string;
  title: string;
  detail: string;
  severity: string;
  status: "open" | "resolved";
  version: number;
  reporter_id: string;
  resolution: string;
  created_at: string;
}
export interface AcceptanceState {
  runs: AcceptanceRun[];
  run: AcceptanceRun | null;
  cases: AcceptanceCase[];
  results: AcceptanceResult[];
  issues: AcceptanceIssue[];
  sources: Record<string, { id: string; label: string }[]>;
  gate: null | {
    ready: boolean;
    covered: number;
    total: number;
    blockers: string[];
    open_major: number;
    open_minor: number;
    devices: string[];
  };
}
export function currentBuild() {
  const src = document.querySelector<HTMLScriptElement>(
    'script[type="module"][src*="/assets/index-"]',
  )?.src;
  return src
    ? new URL(src).pathname.split("/").pop()!
    : import.meta.env.DEV
      ? "development-server"
      : "unknown-build";
}
export function latestResult(data: AcceptanceState, key: string) {
  return data.results
    .filter((r) => r.case_key === key)
    .sort((a, b) => b.attempt - a.attempt)[0];
}
export function connectAcceptance(client: SupabaseClient, company: string) {
  return {
    async read(run: string | null = null): Promise<AcceptanceState> {
      const { data, error } = await client.rpc("acceptance_snapshot", {
        p_company: company,
        p_run: run,
      });
      if (error) throw Error(error.message);
      if (
        !data ||
        !["runs", "cases", "results", "issues"].every((k) =>
          Array.isArray(data[k]),
        ) ||
        !data.sources
      )
        throw Error("Incomplete acceptance response.");
      return data;
    },
    async command(key: string, command: Record<string, unknown>) {
      const { data, error } = await client.rpc("acceptance_command", {
        p_company: company,
        p_key: key,
        p_command: command,
      });
      if (error) throw Error(error.message);
      return data as string;
    },
  };
}
export type AcceptanceConnection = ReturnType<typeof connectAcceptance>;
