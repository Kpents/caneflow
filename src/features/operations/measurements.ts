import { units, decimal } from "../accounting/ledger";
import { validRange } from "./performance";
import type { MeasurementState, Measurement } from "./measurement-api";
export function latestMeasurement(state: MeasurementState, batch: string) {
  return state.measurements
    .filter((m) => m.batch_id === batch)
    .reduce<Measurement | null>(
      (last, m) => (!last || m.version > last.version ? m : last),
      null,
    );
}
export function ratio(n: bigint, d: bigint) {
  return d > 0n ? decimal((n * 10000n + d / 2n) / d) : "Unavailable";
}
export function measuredRuns(
  state: MeasurementState,
  from: string,
  to: string,
) {
  validRange(from, to);
  const batches = state.batches.filter(
    (b) =>
      b.date >= from &&
      b.date <= to &&
      (!b.reversed || (!!b.reversed_on && b.reversed_on > to)),
  );
  const rows = batches
    .map((b) => ({ batch: b, measurement: latestMeasurement(state, b.id) }))
    .filter((r) => r.measurement?.state === "recorded");
  let kg = 0n,
    litres = 0n,
    seconds = 0n;
  for (const { measurement: m } of rows) {
    if (!m) continue;
    if (
      units(m.cane_kg) <= 0n ||
      units(m.extracted_litres) <= 0n ||
      !Number.isSafeInteger(m.duration_seconds) ||
      m.duration_seconds <= 0
    )
      throw Error("Invalid physical measurement response.");
    kg += units(m.cane_kg);
    litres += units(m.extracted_litres);
    seconds += BigInt(m.duration_seconds);
  }
  return {
    rows,
    batches: batches.length,
    missing: batches.length - rows.length,
    kg,
    litres,
    seconds,
    yieldPerKg: ratio(litres, kg),
    litresPerHour:
      seconds > 0n
        ? decimal((litres * 3600n + seconds / 2n) / seconds)
        : "Unavailable",
  };
}
