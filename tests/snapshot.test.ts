import { describe, it, expect } from "vitest";
import { parseSnapshot } from "../src/features/accounting/api";
import { createDemoLedger } from "../src/features/accounting/ledger";
describe("server snapshot boundary", () => {
  it("accepts exact decimal string values without floating point conversion", () => {
    const state = createDemoLedger();
    expect(parseSnapshot(state)).toBe(state);
  });
  it("fails closed on incomplete data, numeric amounts and unbalanced entries", () => {
    expect(() => parseSnapshot({ accounts: [] })).toThrow(/Incomplete/);
    const state = createDemoLedger();
    (state.journals[0].lines[0] as unknown as { debit: number }).debit = 25000;
    expect(() => parseSnapshot(state)).toThrow(/as strings/);
    const unbalanced = createDemoLedger();
    unbalanced.journals[0].lines[0].debit = "1";
    expect(() => parseSnapshot(unbalanced)).toThrow(/unbalanced/);
  });
});
