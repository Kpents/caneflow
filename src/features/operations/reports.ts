import { decimal, units, type LedgerState } from "../accounting/ledger";
import type { BusinessState } from "./model";
export function reportAt(b: BusinessState, from: string, to: string) {
  const validDate = (d: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().slice(0, 10) === d;
  if (!validDate(from) || !validDate(to) || from > to)
    throw new Error("Choose a valid report date range.");
  const dates = new Map(b.ledger.journals.map((j) => [j.id, j.date]));
  const reversals = new Map(
    b.ledger.journals
      .filter((j) => j.reversalOf)
      .map((j) => [j.reversalOf!, j.date]),
  );
  const reversalDate = (id: string | null) => {
    if (!id) return null;
    const date = dates.get(id);
    if (!date)
      throw new Error(
        "A reversal journal is missing from the reporting snapshot.",
      );
    return date;
  };
  const active = (journal: string | null, originalDate: string) =>
    !!journal &&
    originalDate <= to &&
    (!reversals.has(journal) || reversals.get(journal)! > to);
  const ledger: LedgerState = {
    ...b.ledger,
    journals: b.ledger.journals.filter((j) => j.date <= to),
  };
  const invoices = b.sales.invoices
    .filter((i) => active(i.journal_id, i.invoice_date))
    .map((i) => ({
      ...i,
      state: "posted" as const,
      credited: decimal(
        (b.sales.credits ?? [])
          .filter(
            (c) =>
              c.invoice_id === i.id &&
              c.date <= to &&
              (!c.reversal_id || reversalDate(c.reversal_id)! > to),
          )
          .reduce((n, c) => n + units(c.amount), 0n),
      ),
      paid: decimal(
        b.sales.receipts
          .filter(
            (r) =>
              r.invoice_id === i.id &&
              r.receipt_date <= to &&
              (!r.reversal_id || reversalDate(r.reversal_id)! > to),
          )
          .reduce((n, r) => n + units(r.amount), 0n) -
          (b.sales.returns ?? [])
            .filter(
              (r) =>
                r.invoice_id === i.id &&
                r.date <= to &&
                (!r.reversal_id || reversalDate(r.reversal_id)! > to),
            )
            .reduce((n, r) => n + units(r.refund), 0n),
      ),
    }));
  const events = b.operations.events
    .filter(
      (e) =>
        e.date <= to &&
        (!e.reversal_id || reversalDate(e.reversal_id)! > to) &&
        (!e.transfer_reversed_on || e.transfer_reversed_on > to),
    )
    .map((e) => ({
      ...e,
      reversal_id: null,
      paid: decimal(
        b.operations.events
          .filter(
            (p) =>
              p.kind === "payment" &&
              p.document_id === e.id &&
              p.date <= to &&
              (!p.reversal_id || reversalDate(p.reversal_id)! > to),
          )
          .reduce((n, p) => n + units(p.amount ?? "0"), 0n),
      ),
    }));
  const lots = b.operations.lots
    .filter((l) => events.some((e) => e.id === l.event_id))
    .map((l) => {
      const origin = b.operations.events.find((e) => e.id === l.event_id);
      const inbound = origin?.detail.inbound?.find(
        (x) => x.item_id === l.item_id && x.lot === l.code,
      );
      let quantity = units(l.quantity),
        value = units(inbound?.cost ?? l.value ?? "0");
      for (const allocation of events.filter(
        (e) => e.kind === "cost_allocation" && e.detail.lot_id === l.id,
      ))
        value += units(allocation.amount ?? "0");
      for (const e of events) {
        if (e.detail.wip_trace_only === true) continue;
        const consumed = e.detail.consumed as
          { lot_id: string; quantity: string; cost: string }[] | undefined;
        for (const x of consumed ?? [])
          if (x.lot_id === l.id) {
            quantity -= units(x.quantity);
            value -= units(x.cost);
          }
      }
      if (quantity < 0n || value < 0n)
        throw new Error("Historical stock facts are incomplete.");
      return {
        ...l,
        remaining: decimal(quantity),
        remaining_value: decimal(value),
      };
    });
  const periodBalances = new Map<string, bigint>();
  for (const j of ledger.journals.filter((j) => j.date >= from))
    for (const l of j.lines)
      periodBalances.set(
        l.accountId,
        (periodBalances.get(l.accountId) ?? 0n) +
          units(l.debit) -
          units(l.credit),
      );
  const revenue = ledger.accounts
    .filter((a) => a.type === "Revenue")
    .reduce((n, a) => n - (periodBalances.get(a.id) ?? 0n), 0n);
  const expenses = ledger.accounts
    .filter((a) => a.type === "Expense")
    .reduce((n, a) => n + (periodBalances.get(a.id) ?? 0n), 0n);
  const cogs = b.operations.settings
    ? (periodBalances.get(b.operations.settings.cogs) ?? 0n)
    : null;
  const profitByProduct = new Map<
    string,
    { name: string; quantity: bigint; revenue: bigint; cost: bigint }
  >();
  for (const i of b.sales.invoices) {
    if (!i.journal_id) continue;
    const sign = BigInt(
      Number(i.invoice_date >= from && i.invoice_date <= to) -
        Number(
          !!reversals.get(i.journal_id) &&
            reversals.get(i.journal_id)! >= from &&
            reversals.get(i.journal_id)! <= to,
        ),
    );
    if (!sign) continue;
    for (const line of i.lines) {
      const p = profitByProduct.get(line.product_id) ?? {
        name: line.name,
        quantity: 0n,
        revenue: 0n,
        cost: 0n,
      };
      p.quantity += BigInt(line.quantity) * sign;
      p.revenue += units(line.total) * sign;
      profitByProduct.set(line.product_id, p);
    }
  }
  for (const e of b.operations.events.filter((e) => e.kind === "sale")) {
    const reversed = e.reversal_id ? dates.get(e.reversal_id) : undefined;
    const sign = BigInt(
      Number(e.date >= from && e.date <= to) -
        Number(!!reversed && reversed >= from && reversed <= to),
    );
    for (const x of (e.detail.consumed ?? []) as {
      item_id: string;
      cost: string;
    }[]) {
      const product = b.operations.items.find(
        (i) => i.id === x.item_id,
      )?.product_id;
      if (product) {
        const p = profitByProduct.get(product) ?? {
          name: b.sales.products.find((p) => p.id === product)?.name ?? product,
          quantity: 0n,
          revenue: 0n,
          cost: 0n,
        };
        p.cost += units(x.cost) * sign;
        profitByProduct.set(product, p);
      }
    }
  }
  // Stock-linked credits carry product attribution; amount-only allowances remain unassigned.
  for (const r of b.sales.returns ?? []) {
    const reversed = r.reversal_id ? reversalDate(r.reversal_id) : null;
    const sign = BigInt(
      Number(r.date >= from && r.date <= to) -
        Number(!!reversed && reversed >= from && reversed <= to),
    );
    for (const l of r.lines) {
      const p = profitByProduct.get(l.product_id) ?? {
        name:
          b.sales.products.find((p) => p.id === l.product_id)?.name ??
          l.product_id,
        quantity: 0n,
        revenue: 0n,
        cost: 0n,
      };
      p.quantity -= BigInt(l.quantity) * sign;
      p.revenue -= units(l.amount) * sign;
      if (r.disposition === "restock")
        p.cost -=
          (l.allocations ?? []).reduce((n, a) => n + units(a.cost), 0n) * sign;
      profitByProduct.set(l.product_id, p);
    }
  }
  const cashIds = b.sales.settings
    ? [
        b.sales.settings.cash,
        b.sales.settings.bank,
        b.sales.settings.mobile_money,
      ]
    : [];
  const cashOpening = b.ledger.journals
    .filter((j) => j.date < from)
    .reduce(
      (n, j) =>
        n +
        j.lines
          .filter((l) => cashIds.includes(l.accountId))
          .reduce((s, l) => s + units(l.debit) - units(l.credit), 0n),
      0n,
    );
  const cashMovements = ledger.journals
    .filter((j) => j.date >= from)
    .map((j) => ({
      ...j,
      net: j.lines
        .filter((l) => cashIds.includes(l.accountId))
        .reduce((s, l) => s + units(l.debit) - units(l.credit), 0n),
    }))
    .filter((j) => j.net !== 0n);
  return {
    snapshot: {
      ...b,
      ledger,
      sales: { ...b.sales, invoices },
      operations: { ...b.operations, events, lots },
    },
    revenue,
    expenses,
    cogs,
    profit: revenue - expenses,
    profitByProduct: [...profitByProduct.entries()].map(([id, p]) => ({
      id,
      ...p,
    })),
    cashOpening,
    cashMovements,
  };
}
