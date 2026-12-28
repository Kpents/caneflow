import { units, decimal } from "../accounting/ledger";
import type { OperationsState, Recipe } from "./model";
export function validRange(from: string, to: string) {
  for (const d of [from, to])
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(d) ||
      !Number.isFinite(Date.parse(d)) ||
      new Date(d).toISOString().slice(0, 10) !== d
    )
      throw Error("Choose valid performance dates.");
  if (from > to) throw Error("Performance start must be before its end.");
}
export function percent(n: bigint, d: bigint) {
  if (d === 0n) return "Not measurable";
  const scaled = (n * 10000n + (n < 0n ? -d / 2n : d / 2n)) / d;
  return (
    (scaled < 0n ? "-" : "") +
    String((scaled < 0n ? -scaled : scaled) / 100n) +
    "." +
    String((scaled < 0n ? -scaled : scaled) % 100n).padStart(2, "0") +
    "%"
  );
}
export function performance(s: OperationsState, from: string, to: string) {
  validRange(from, to);
  const batches = s.events
    .filter(
      (e) =>
        e.kind === "production" &&
        e.date >= from &&
        e.date <= to &&
        (!e.reversal_id ||
          (typeof e.detail.reversed_on === "string" &&
            e.detail.reversed_on > to)),
    )
    .map((e) => {
      const recipe = e.detail.recipe as Recipe | undefined,
        outputs = e.detail.inbound ?? [],
        output = outputs.reduce((n, x) => n + units(x.quantity), 0n),
        actual = e.detail.actual_inputs as
          { item_id: string; quantity: string }[] | undefined;
      const inputs = (recipe?.inputs ?? []).map((x) => {
        const found = actual?.find((a) => a.item_id === x.item_id);
        const expected = (units(x.quantity) * output) / 10000n;
        const used = found ? units(found.quantity) : null;
        const item = s.items.find((i) => i.id === x.item_id);
        return {
          id: x.item_id,
          name: item?.name ?? x.item_id,
          unit: item?.unit ?? "unknown",
          expected,
          actual: used,
          variance: used === null ? null : used - expected,
          index: used === null ? null : percent(expected, used),
        };
      });
      const allocations = s.events.filter(
        (a) =>
          a.kind === "cost_allocation" &&
          a.detail.batch_id === e.id &&
          a.date <= to &&
          (!a.reversal_id ||
            (typeof a.detail.reversed_on === "string" &&
              a.detail.reversed_on > to)),
      );
      // Allocation records link to the produced lot; derive that link from immutable lot origins.
      const lotIds = s.lots.filter((l) => l.event_id === e.id).map((l) => l.id);
      const linked = s.events.filter(
        (a) =>
          a.kind === "cost_allocation" &&
          lotIds.includes(String(a.detail.lot_id)) &&
          a.date <= to &&
          (!a.reversal_id ||
            (typeof a.detail.reversed_on === "string" &&
              a.detail.reversed_on > to)),
      );
      const cost =
        e.amount === null
          ? null
          : units(e.amount) +
            [
              ...new Map(
                [...allocations, ...linked].map((a) => [a.id, a]),
              ).values(),
            ].reduce((n, a) => n + units(a.amount ?? "0"), 0n);
      return {
        id: e.id,
        date: e.date,
        reference: e.reference,
        recipe: recipe?.name ?? "Historical recipe unavailable",
        revision: recipe?.version ?? null,
        output,
        inputs,
        cost,
        notes: e.detail.notes ?? "",
        complete:
          !!recipe &&
          !!actual &&
          inputs.length > 0 &&
          inputs.every((x) => x.actual !== null),
        costPerBottle:
          cost === null || output === 0n
            ? null
            : (cost * 10000n + output / 2n) / output,
      };
    });
  return {
    batches,
    output: batches.reduce((n, b) => n + b.output, 0n),
    incomplete: batches.filter((b) => !b.complete).length,
  };
}
export function performanceCsv(p: ReturnType<typeof performance>) {
  return p.batches.flatMap((b) =>
    b.inputs.length
      ? b.inputs.map((x) => [
          b.date,
          b.reference,
          b.recipe,
          String(b.revision ?? ""),
          decimal(b.output),
          x.name,
          x.unit,
          decimal(x.expected),
          x.actual === null ? "Unavailable" : decimal(x.actual),
          x.variance === null ? "Unavailable" : decimal(x.variance),
          x.index ?? "Unavailable",
          b.cost === null ? "Restricted" : decimal(b.cost),
        ])
      : [
          [
            b.date,
            b.reference,
            b.recipe,
            "",
            decimal(b.output),
            "Historical inputs unavailable",
          ],
        ],
  );
}
