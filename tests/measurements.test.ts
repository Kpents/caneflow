import { it, expect } from "vitest";
import { measuredRuns, ratio } from "../src/features/operations/measurements";
import type {
  Measurement,
  MeasurementState,
} from "../src/features/operations/measurement-api";
const row = (
  batch: string,
  kg: string,
  litres: string,
  seconds: number,
  extra: Partial<Measurement> = {},
): Measurement => ({
  id: batch + "-1",
  batch_id: batch,
  version: 1,
  previous_id: null,
  state: "recorded",
  batch_reference: batch,
  batch_date: "2026-12-24",
  cane_inputs: [],
  cane_kg: kg,
  extracted_litres: litres,
  started_at: "2026-12-24T08:00:00Z",
  ended_at: "2026-12-24T08:30:00Z",
  duration_seconds: seconds,
  reason: "Synthetic reviewed physical measurement",
  recorded_by: "synthetic-worker",
  recorded_at: "2026-12-24T09:00:00Z",
  ...extra,
});
function state(): MeasurementState {
  return {
    batches: ["a", "b"].map((id) => ({
      id,
      reference: id,
      date: "2026-12-24",
      reversed: false,
      reversed_on: null,
      inputs: [],
    })),
    measurements: [row("a", "1", "0.5", 1800), row("b", "2", "3", 900)],
  };
}
it("uses exact weighted measured litres/kg and litres/hour rather than averaging ratios or inferring a mass percentage", () => {
  const report = measuredRuns(state(), "2026-12-01", "2026-12-24");
  expect(report.kg).toBe(30000n);
  expect(report.litres).toBe(35000n);
  expect(report.seconds).toBe(2700n);
  expect(report.yieldPerKg).toBe("1.1667");
  expect(report.litresPerHour).toBe("4.6667");
  expect(ratio(1n, 3n)).toBe("0.3333");
  expect(ratio(2n, 3n)).toBe("0.6667");
});
it("takes only the latest revision, excludes withdrawals without resurrecting old readings and reports missing coverage", () => {
  const s = state();
  s.measurements.push(
    row("a", "1", "0.7", 1800, { id: "a2", version: 2 }),
    row("b", "2", "3", 900, { id: "b2", version: 2, state: "withdrawn" }),
  );
  let report = measuredRuns(s, "2026-12-01", "2026-12-24");
  expect(report.rows).toHaveLength(1);
  expect(report.missing).toBe(1);
  expect(report.yieldPerKg).toBe("0.7000");
  s.batches[0].reversed = true;
  s.batches[0].reversed_on = "2026-12-25";
  expect(measuredRuns(s, "2026-12-01", "2026-12-24").rows).toHaveLength(1);
  report = measuredRuns(s, "2026-12-01", "2026-12-25");
  expect(report.rows).toHaveLength(0);
  expect(report.yieldPerKg).toBe("Unavailable");
});
it("rejects bad report dates and invalid measurement quantities or elapsed time rather than showing invented rates", () => {
  const s = state();
  expect(() => measuredRuns(s, "2026-12-25", "2026-12-24")).toThrow(
    "start must be before",
  );
  expect(() => measuredRuns(s, "2026-02-30", "2026-12-24")).toThrow(
    "valid performance dates",
  );
  s.measurements[0].duration_seconds = 0;
  expect(() => measuredRuns(s, "2026-12-01", "2026-12-24")).toThrow(
    "Invalid physical measurement",
  );
  expect(ratio(1n, 0n)).toBe("Unavailable");
});
