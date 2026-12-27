import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { exactMoney, decimal, units } from "../accounting/ledger";
import { csvText } from "../../lib/csv";
import { summarize, type BusinessState } from "./model";
import type { OperationsConnection } from "./api";
import "./operations.css";
const money = exactMoney;
export default function Business({
  connection,
  name,
  view,
}: {
  connection: OperationsConnection;
  name: string;
  view: "overview" | "reports";
}) {
  const [data, setData] = useState<BusinessState | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false);
  async function load() {
    setLoading(true);
    setError("");
    try {
      setData(await connection.business());
    } catch (e) {
      setData(null);
      setError(
        e instanceof Error ? e.message : "Unable to load business reports.",
      );
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    let active = true;
    connection
      .business()
      .then((x) => {
        if (active) setData(x);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [connection]);
  const s = data ? summarize(data) : null;
  function exportReport() {
    if (!s || !data) return;
    const rows = [
      ["Section", "Account / metric", "GHS"],
      ["Income", "Revenue", decimal(s.revenue)],
      ["Income", "Expenses", decimal(s.expenses)],
      ["Income", "Net result", decimal(s.profit)],
      ...data.ledger.accounts.map((a) => [
        "Trial balance",
        a.code + " " + a.name,
        decimal(s.balances.get(a.id) ?? 0n),
      ]),
      ["Control", "Balance sheet difference", decimal(s.balanceDifference)],
      ["Control", "Inventory lots", decimal(s.stockValue)],
      [
        "Control",
        "Inventory ledger",
        s.stockLedger === null ? "Not configured" : decimal(s.stockLedger),
      ],
    ];
    const url = URL.createObjectURL(
      new Blob(
        ["\uFEFF" + rows.map((r) => r.map(csvText).join(",")).join("\r\n")],
        { type: "text/csv;charset=utf-8" },
      ),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "caneflow-pilot-report.csv";
    a.click();
    URL.revokeObjectURL(url);
  }
  const date = new Date().toISOString().slice(0, 10);
  function aging(due: string) {
    const days = Math.max(
      0,
      Math.floor((Date.parse(date) - Date.parse(due)) / 86400000),
    );
    return due >= date
      ? "Not overdue"
      : days <= 30
        ? "1–30 days"
        : days <= 60
          ? "31–60 days"
          : days <= 90
            ? "61–90 days"
            : "90+ days";
  }
  return (
    <div className="operations">
      <div className="sales-title">
        <div>
          <p className="eyebrow">SOCANE · INTERNAL PILOT</p>
          <h1>
            {view === "overview" ? "Business overview" : "Financial reports"}
          </h1>
          <p>{name} · all recorded entries</p>
        </div>
        <div className="sales-actions">
          <Button variant="outline" onClick={load} disabled={loading}>
            Refresh reports
          </Button>
          <Button variant="outline" disabled={!s} onClick={exportReport}>
            Export report CSV
          </Button>
        </div>
      </div>
      <div className="accounting-notice">
        <div>
          <b>Connected pilot data</b>
          <p>
            These figures come from one consistent database snapshot. All
            recorded journals are included; this is not a date-filtered or
            statutory report. Financial setup still requires accountant review.
          </p>
        </div>
      </div>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {!s || !data ? (
        <p role="status">
          {error ? "Refresh to retry." : "Loading business data…"}
        </p>
      ) : (
        <>
          <div className="ops-metrics">
            {[
              ["Revenue", s.revenue],
              ["Expenses", s.expenses],
              ["Net result", s.profit],
              ["Receivables", s.ar],
              ["Payables", s.ap],
              ["Stock value", s.stockValue],
            ].map(([label, value]) => (
              <div className="panel" key={String(label)}>
                <span>{label}</span>
                <b>{money(value as bigint)}</b>
              </div>
            ))}
          </div>
          <div className="ops-columns">
            <section className="panel sales-panel">
              <h2>Income statement</h2>
              <p>All recorded activity · material cost of production only</p>
              <dl className="ops-statement">
                <dt>Revenue</dt>
                <dd>{money(s.revenue)}</dd>
                <dt>Cost of goods sold</dt>
                <dd>
                  {s.cogs === null ? "Configure operations" : money(s.cogs)}
                </dd>
                <dt>Gross result</dt>
                <dd>
                  {s.cogs === null
                    ? "Not available"
                    : money(s.revenue - s.cogs)}
                </dd>
                <dt>Other expenses</dt>
                <dd>
                  {s.cogs === null
                    ? money(s.expenses)
                    : money(s.expenses - s.cogs)}
                </dd>
                <dt>Net result</dt>
                <dd>{money(s.profit)}</dd>
              </dl>
            </section>
            <section className="panel sales-panel">
              <h2>Balance sheet</h2>
              <p>All recorded entries · earnings shown separately</p>
              <dl className="ops-statement">
                <dt>Assets</dt>
                <dd>{money(s.assets)}</dd>
                <dt>Liabilities</dt>
                <dd>{money(s.liabilities)}</dd>
                <dt>Posted equity</dt>
                <dd>{money(s.equity)}</dd>
                <dt>Accumulated result</dt>
                <dd>{money(s.profit)}</dd>
                <dt>Difference</dt>
                <dd
                  className={
                    s.balanceDifference === 0n ? "balanced-text" : "form-error"
                  }
                >
                  {money(s.balanceDifference)}
                </dd>
              </dl>
            </section>
          </div>
          <section className="panel sales-panel">
            <h2>Reconciliation checks</h2>
            <div className="ops-checks">
              <p>
                Balance sheet:{" "}
                <b>
                  {s.balanceDifference === 0n
                    ? "Balanced"
                    : money(s.balanceDifference) + " difference"}
                </b>
              </p>
              <p>
                Stock lots vs inventory ledger:{" "}
                <b>
                  {s.stockLedger === null
                    ? "Operational accounts not configured"
                    : s.stockLedger === s.stockValue
                      ? "Reconciled"
                      : money(s.stockLedger - s.stockValue) +
                        " difference — review manual journals"}
                </b>
              </p>
              <p>
                Receivable control vs open invoices:{" "}
                <b>
                  {data.sales.settings
                    ? (s.balances.get(data.sales.settings.receivable) ?? 0n) ===
                      s.ar
                      ? "Reconciled"
                      : "Difference — review manual journals"
                    : "Sales accounts not configured"}
                </b>
              </p>
              <p>
                Payable control vs open bills:{" "}
                <b>
                  {data.operations.settings
                    ? -(
                        s.balances.get(data.operations.settings.payable) ?? 0n
                      ) === s.ap
                      ? "Reconciled"
                      : "Difference — review manual journals"
                    : "Operational accounts not configured"}
                </b>
              </p>
            </div>
          </section>
          {view === "overview" && (
            <section className="panel sales-panel">
              <h2>Daily attention</h2>
              {!data.operations.settings && (
                <p>
                  Configure operational accounts before enabling stock-linked
                  sales.
                </p>
              )}
              <p>
                {
                  data.operations.items.filter(
                    (i) => i.active && units(i.on_hand) <= units(i.minimum),
                  ).length
                }{" "}
                active items at or below minimum stock.
              </p>
              <p>
                {
                  data.operations.lots.filter(
                    (l) =>
                      units(l.remaining) > 0n &&
                      l.expires_on &&
                      l.expires_on < date,
                  ).length
                }{" "}
                expired lots still on hand. Expired stock cannot be sold or
                consumed in production.
              </p>
              <p>
                {
                  data.operations.events.filter(
                    (e) => e.kind === "production" && !e.reversal_id,
                  ).length
                }{" "}
                active production batches recorded.
              </p>
              <p>
                {data.sales.invoices.filter((i) => i.state === "draft").length}{" "}
                invoice drafts waiting for review.
              </p>
            </section>
          )}
          <section className="panel sales-panel">
            <h2>Cash, bank & mobile money</h2>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>Ledger balance</th>
                  </tr>
                </thead>
                <tbody>
                  {data.ledger.accounts
                    .filter(
                      (a) =>
                        data.sales.settings &&
                        ["cash", "bank", "mobile_money"].some(
                          (k) =>
                            data.sales.settings?.[
                              k as keyof typeof data.sales.settings
                            ] === a.id,
                        ),
                    )
                    .map((a) => (
                      <tr key={a.id}>
                        <td>
                          {a.code} · {a.name}
                        </td>
                        <td>{money(s.balances.get(a.id) ?? 0n)}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            <p>Account balances, not a formal cash flow statement.</p>
          </section>
          <div className="ops-columns">
            <section className="panel sales-panel">
              <h2>Receivables ageing</h2>
              <p>Current open documents · ageing on {date}</p>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Customer / invoice</th>
                      <th>Due</th>
                      <th>Age</th>
                      <th>Outstanding</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.sales.invoices
                      .filter(
                        (i) =>
                          i.state === "posted" &&
                          units(i.total) > units(i.paid),
                      )
                      .map((i) => (
                        <tr key={i.id}>
                          <td>
                            {i.customer_snapshot.name}
                            <br />
                            {i.number}
                          </td>
                          <td>{i.due_date}</td>
                          <td>{aging(i.due_date)}</td>
                          <td>{money(units(i.total) - units(i.paid))}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </section>
            <section className="panel sales-panel">
              <h2>Payables ageing</h2>
              <p>Current open bills · ageing on {date}</p>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Supplier / bill</th>
                      <th>Due</th>
                      <th>Age</th>
                      <th>Outstanding</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.bills
                      .filter(
                        (e) => units(e.amount ?? "0") > units(e.paid ?? "0"),
                      )
                      .map((e) => (
                        <tr key={e.id}>
                          <td>
                            {
                              data.operations.suppliers.find(
                                (x) => x.id === e.supplier_id,
                              )?.name
                            }
                            <br />
                            {e.reference}
                          </td>
                          <td>{e.due_date}</td>
                          <td>{aging(e.due_date ?? e.date)}</td>
                          <td>
                            {money(
                              units(e.amount ?? "0") - units(e.paid ?? "0"),
                            )}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
          <section className="panel sales-panel">
            <h2>Recent posted journals</h2>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Reference</th>
                    <th>Description</th>
                  </tr>
                </thead>
                <tbody>
                  {[...data.ledger.journals]
                    .reverse()
                    .slice(0, 12)
                    .map((j) => (
                      <tr key={j.id}>
                        <td>{j.date}</td>
                        <td>{j.reference}</td>
                        <td>{j.description}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
