import { describe, it, expect } from "vitest";
import {
  multiplyQuantity,
  perUnitCost,
  parseOperations,
  summarize,
} from "../src/features/operations/model";
describe("Pilot reporting and quantities", () => {
  it("rounds displayed material cost per bottle without changing posted totals", () => {
    expect(perUnitCost("4", "4")).toBe("1.0000");
    expect(perUnitCost("1", "3")).toBe("0.3333");
    expect(() => perUnitCost("1", "0")).toThrow();
  });
  it("calculates recipe requirements exactly and rejects hidden rounding", () => {
    expect(multiplyQuantity("0.25", "4")).toBe("1.0000");
    expect(() => multiplyQuantity("0.0001", "0.0001")).toThrow(/four decimals/);
  });
  it("rejects numeric stock quantities from an API", () => {
    expect(() =>
      parseOperations({
        suppliers: [],
        items: [{ minimum: 0, on_hand: "0" }],
        lots: [],
        recipes: [],
        events: [],
        settings: null,
        accounts: [],
        products: [],
      }),
    ).toThrow(/decimal strings/);
  });
  it("reconciles assets with equity and accumulated result", () => {
    const s = summarize({
      ledger: {
        accounts: [
          {
            id: "cash",
            code: "1000",
            name: "cash",
            type: "Asset",
            active: true,
          },
          {
            id: "sales",
            code: "4000",
            name: "sales",
            type: "Revenue",
            active: true,
          },
        ],
        journals: [
          {
            id: "j",
            key: "k",
            date: "2026-12-27",
            postedAt: "",
            reference: "Synthetic",
            description: "Synthetic",
            lines: [
              { accountId: "cash", debit: "0.3003", credit: "0" },
              { accountId: "sales", debit: "0", credit: "0.3003" },
            ],
          },
        ],
        periods: [],
        audit: [],
      },
      sales: {
        customers: [],
        products: [],
        invoices: [],
        receipts: [],
        settings: null,
        accounts: [],
      },
      operations: {
        suppliers: [],
        items: [],
        lots: [],
        recipes: [],
        events: [],
        settings: null,
        accounts: [],
        products: [],
      },
    });
    expect(s.profit).toBe(3003n);
    expect(s.balanceDifference).toBe(0n);
  });
});
