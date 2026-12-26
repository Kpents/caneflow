import { it, expect } from "vitest";
import { csvText } from "../src/lib/csv";
it("escapes textual CSV cells and neutralizes spreadsheet formulas", () => {
  expect(csvText('QA "bank", cash')).toBe('"QA ""bank"", cash"');
  expect(csvText("=1+1")).toBe('"\'=1+1"');
  expect(csvText("  @SUM(1)")).toBe('"\'  @SUM(1)"');
});
