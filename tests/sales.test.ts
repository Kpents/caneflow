import { describe, it, expect } from "vitest";
import { lineTotal, parseSales } from "../src/features/sales/model";
import {
  menuFlavours,
  menuPrices,
  menuSizes,
  passionPrices,
} from "../src/features/sales/menu";
describe("Sales exact amounts and menu reference", () => {
  it("multiplies whole bottles without floating-point loss", () => {
    expect(lineTotal("0.1001", "3")).toBe("0.3003");
    expect(lineTotal("250", "999999")).toBe("249999750.0000");
  });
  it("rejects fractional quantities and excess precision", () => {
    expect(() => lineTotal("1", "1.5")).toThrow();
    expect(() => lineTotal("0.00001", "1")).toThrow();
    expect(() => lineTotal("9999999999999999", "2")).toThrow();
  });
  it("retains the six published sizes and Hello Passion exception", () => {
    expect(menuFlavours).toHaveLength(14);
    expect(menuSizes).toEqual([250, 350, 500, 1000, 2000, 4500]);
    expect(menuPrices).toEqual(["20", "25", "35", "60", "120", "240"]);
    expect(passionPrices).toEqual(["25", "30", "40", "70", "140", "250"]);
  });
  it("rejects numeric prices from an unsafe API response", () => {
    expect(() =>
      parseSales({
        customers: [],
        products: [{ price: 20 }],
        invoices: [],
        receipts: [],
        accounts: [],
        settings: null,
      }),
    ).toThrow(/decimal strings/);
  });
});
