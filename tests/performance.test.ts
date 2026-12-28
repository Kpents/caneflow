import { it, expect } from "vitest";
import { percent, performance } from "../src/features/operations/performance";
import type { OperationsState } from "../src/features/operations/model";
it("keeps recipe comparisons unavailable when facts are missing and handles zero use honestly", () => {
  const s: OperationsState = {
    suppliers: [],
    items: [],
    lots: [],
    recipes: [
      {
        id: "r",
        name: "Changed current recipe",
        output_item: "f",
        inputs: [{ item_id: "raw", quantity: "99" }],
        version: 99,
        active: true,
      },
    ],
    events: [
      {
        id: "b",
        kind: "production",
        reference: "Synthetic",
        date: "2026-12-24",
        due_date: null,
        supplier_id: null,
        document_id: null,
        amount: null,
        paid: null,
        journal_id: "j",
        reversal_id: null,
        detail: { inbound: [{ item_id: "f", quantity: "4" }] },
      },
    ],
    settings: null,
    accounts: [],
    products: [],
  };
  let r = performance(s, "2026-12-01", "2026-12-31");
  expect(r.incomplete).toBe(1);
  expect(r.batches[0].inputs).toEqual([]);
  expect(r.batches[0].cost).toBe(null);
  s.events[0].detail.recipe = {
    name: "Original",
    version: 1,
    inputs: [{ item_id: "raw", quantity: "0.25" }],
  };
  s.events[0].detail.actual_inputs = [{ item_id: "raw", quantity: "0" }];
  r = performance(s, "2026-12-01", "2026-12-31");
  expect(r.batches[0].inputs[0]).toMatchObject({
    expected: 10000n,
    actual: 0n,
    index: "Not measurable",
  });
  expect(r.batches[0].recipe).toBe("Original");
  expect(percent(1n, 3n)).toBe("33.33%");
  expect(() => performance(s, "2026-02-30", "2026-12-31")).toThrow(/valid/);
});
