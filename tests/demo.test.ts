import { describe, it, expect } from "vitest";
import { filteredTransactions, periods } from "../src/lib/demo";
describe("synthetic dashboard fixtures", () => {
  it("keeps period boundaries distinct", () => {
    expect(filteredTransactions("This month")).toHaveLength(4);
    expect(filteredTransactions("Last month")).toHaveLength(1);
    expect(filteredTransactions("Last month")[0].date).toMatch(/^2026-11/);
  });
  it("searches reference, counterparty and payment without case sensitivity", () => {
    expect(filteredTransactions("This month", "OSU")).toHaveLength(1);
    expect(filteredTransactions("This month", "DEMO-1047")[0].amount).toBe(
      -1450,
    );
    expect(filteredTransactions("This month", "mobile")).toHaveLength(1);
    expect(filteredTransactions("This month", "missing")).toHaveLength(0);
  });
  it("keeps presentation totals internally consistent", () => {
    for (const p of Object.values(periods)) {
      expect(p.gross - p.expenses).toBe(p.net);
      expect(
        p.chart.reduce((sum, row) => sum + Number(row[1]), 0) * 1000,
      ).toBeCloseTo(p.revenue);
      expect(
        p.chart.reduce((sum, row) => sum + Number(row[2]), 0) * 1000,
      ).toBeCloseTo(p.revenue - p.net);
    }
  });
});
