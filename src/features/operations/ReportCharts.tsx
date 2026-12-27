import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from "recharts";
import { exactMoney, units } from "../accounting/ledger";
import type { BusinessState } from "./model";
export default function ReportCharts({
  data,
  from,
  to,
}: {
  data: BusinessState;
  from: string;
  to: string;
}) {
  const accounts = new Map(data.ledger.accounts.map((a) => [a.id, a.type]));
  const cashIds = data.sales.settings
    ? [
        data.sales.settings.cash,
        data.sales.settings.bank,
        data.sales.settings.mobile_money,
      ]
    : [];
  const months = new Map<
    string,
    { revenue: bigint; expenses: bigint; cash: bigint }
  >();
  for (const j of data.ledger.journals.filter(
    (j) => j.date >= from && j.date <= to,
  )) {
    const key = j.date.slice(0, 7),
      m = months.get(key) ?? { revenue: 0n, expenses: 0n, cash: 0n };
    for (const l of j.lines) {
      const n = units(l.debit) - units(l.credit);
      if (accounts.get(l.accountId) === "Revenue") m.revenue -= n;
      if (accounts.get(l.accountId) === "Expense") m.expenses += n;
      if (cashIds.includes(l.accountId)) m.cash += n;
    }
    months.set(key, m);
  }
  const rows = [...months]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, m]) => ({
      month,
      revenue: Number(m.revenue) / 10000,
      expenses: Number(m.expenses) / 10000,
      cash: Number(m.cash) / 10000,
      revenueExact: m.revenue,
      expensesExact: m.expenses,
      cashExact: m.cash,
    }));
  return (
    <div className="ops-columns report-charts">
      {(["income", "cash"] as const).map((kind) => (
        <section className="panel sales-panel" key={kind}>
          <h2>
            {kind === "income" ? "Revenue vs expenses" : "Net cash movement"}
          </h2>
          <p>
            {from} to {to} · GHS · exact totals are in the report tables.
          </p>
          {!rows.length ||
          rows.every((r) =>
            kind === "income"
              ? r.revenue === 0 && r.expenses === 0
              : r.cash === 0,
          ) ? (
            <p>
              No recorded movement in the configured accounts for this period.
            </p>
          ) : (
            <div style={{ height: 240, width: "100%", minWidth: 0 }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={rows}
                  margin={{ left: 4, right: 12 }}
                  accessibilityLayer
                >
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} width={60} />
                  <Tooltip
                    content={({ active, payload, label }) => {
                      if (!active || !payload?.length) return null;
                      const row = payload[0].payload;
                      return (
                        <div className="panel report-tooltip">
                          <b>{label}</b>
                          {payload.map((p) => (
                            <p key={String(p.dataKey)}>
                              {p.name}:{" "}
                              {exactMoney(row[String(p.dataKey) + "Exact"])}
                            </p>
                          ))}
                        </div>
                      );
                    }}
                  />
                  <Legend />
                  {kind === "income" ? (
                    <>
                      <Bar dataKey="revenue" name="Revenue" fill="#215831" />
                      <Bar dataKey="expenses" name="Expenses" fill="#A5D65D" />
                    </>
                  ) : (
                    <Bar
                      dataKey="cash"
                      name="Net cash movement"
                      fill="#215831"
                    />
                  )}
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
