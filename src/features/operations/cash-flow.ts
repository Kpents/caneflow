import { units, decimal } from "../accounting/ledger";
import { validRange } from "./performance";
import type { BusinessState } from "./model";
export type CashCategory = "operating" | "investing" | "financing";
export interface CashReview {
  journal_id: string;
  cash_accounts: string[];
  lines: { category: CashCategory; inflow: string; outflow: string }[];
  reason: string;
  version: number;
  reviewed_at: string;
  reviewed_by: string;
}
export function cashFlow(b: BusinessState, from: string, to: string) {
  validRange(from, to);
  const ids = [
    ...new Set(
      b.sales.settings
        ? [
            b.sales.settings.cash,
            b.sales.settings.bank,
            b.sales.settings.mobile_money,
          ]
        : [],
    ),
  ].sort();
  const sums = {
    operating: { inflow: 0n, outflow: 0n },
    investing: { inflow: 0n, outflow: 0n },
    financing: { inflow: 0n, outflow: 0n },
  };
  let opening = 0n,
    closing = 0n,
    unclassified = 0n;
  const rows = b.ledger.journals
    .filter((j) => j.date <= to)
    .map((j) => {
      const cash = j.lines.filter((l) => ids.includes(l.accountId));
      const inflow = cash.reduce((n, l) => n + units(l.debit), 0n),
        outflow = cash.reduce((n, l) => n + units(l.credit), 0n),
        net = inflow - outflow;
      closing += net;
      if (j.date < from) opening += net;
      const original = j.reversalOf ?? j.id,
        review = b.cashFlowReviews?.find((r) => r.journal_id === original),
        transfer =
          j.lines.every((l) => ids.includes(l.accountId)) && net === 0n;
      let problem = "";
      let lines: CashReview["lines"] = [];
      if (
        review &&
        JSON.stringify([...review.cash_accounts].sort()) !== JSON.stringify(ids)
      )
        problem = "Cash mappings changed; review again";
      if (!transfer && inflow + outflow > 0n) {
        if (!review) problem = "Needs review";
        else if (
          JSON.stringify([...review.cash_accounts].sort()) !==
          JSON.stringify(ids)
        )
          problem = "Cash mappings changed; review again";
        else {
          lines = review.lines.map((l) => ({
            ...l,
            inflow: j.reversalOf ? l.outflow : l.inflow,
            outflow: j.reversalOf ? l.inflow : l.outflow,
          }));
          const rin = lines.reduce((n, l) => n + units(l.inflow), 0n),
            rout = lines.reduce((n, l) => n + units(l.outflow), 0n);
          if (rin - rout !== net || rin > inflow || rout > outflow)
            problem = "Review does not reconcile";
        }
      }
      return {
        ...j,
        inflow,
        outflow,
        net,
        original,
        review,
        transfer,
        problem,
        lines,
      };
    })
    .filter(
      (j) => j.date >= from && (j.inflow + j.outflow > 0n || !!j.problem),
    );
  for (const r of rows) {
    if (r.problem) {
      unclassified += r.net;
      continue;
    }
    for (const l of r.lines) {
      sums[l.category].inflow += units(l.inflow);
      sums[l.category].outflow += units(l.outflow);
    }
  }
  const classified = Object.values(sums).reduce(
      (n, s) => n + s.inflow - s.outflow,
      0n,
    ),
    difference = closing - opening - classified - unclassified;
  return {
    ids,
    sums,
    opening,
    closing,
    classified,
    unclassified,
    difference,
    rows,
    missing: rows.filter((r) => r.problem).length,
    configured: ids.length > 0,
  };
}
export function cashFlowCsv(r: ReturnType<typeof cashFlow>) {
  return [
    ["Cash flow", "Opening", decimal(r.opening)],
    ...Object.entries(r.sums).flatMap(([c, x]) => [
      [c, "Receipts", decimal(x.inflow)],
      [c, "Payments", decimal(x.outflow)],
      [c, "Net", decimal(x.inflow - x.outflow)],
    ]),
    ["Cash flow", "Unclassified net", decimal(r.unclassified)],
    ["Cash flow", "Closing", decimal(r.closing)],
    ["Cash flow", "Control difference", decimal(r.difference)],
    ["Cash flow", "Pending reviews", String(r.missing)],
    ...r.rows.map((j) => [
      "Cash flow journal",
      j.date,
      j.reference,
      decimal(j.net),
      j.transfer ? "Internal transfer" : j.problem || "Reviewed",
      j.review?.reason ?? "",
    ]),
  ];
}
