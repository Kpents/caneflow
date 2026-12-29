import { useEffect, useState, lazy, Suspense } from "react";
import { Button } from "../../components/ui/button";
import { exactMoney, decimal, units } from "../accounting/ledger";
import { csvText } from "../../lib/csv";
import { summarize, type BusinessState } from "./model";
import ReportCharts from "./ReportCharts";
import { reportAt } from "./reports";
import type { OperationsConnection } from "./api";
import "./operations.css";
import CashFlow from "./CashFlow";
const Performance = lazy(() => import("./ManufacturingPerformance"));
import { cashFlow, cashFlowCsv } from "./cash-flow";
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
  const [from, setFrom] = useState(new Date().toISOString().slice(0, 8) + "01"),
    [to, setTo] = useState(new Date().toISOString().slice(0, 10));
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
  let report: ReturnType<typeof reportAt> | null = null;
  let reportError = "";
  try {
    if (data) report = reportAt(data, from, to);
  } catch (e) {
    reportError = e instanceof Error ? e.message : "Invalid report dates";
  }
  const snapshot = report?.snapshot;
  const s = snapshot ? summarize(snapshot) : null;
  function exportReport() {
    if (!s || !data || !report || !snapshot) return;
    const rows = [
      ["Section", "Account / metric", "GHS"],
      ["Period", from, to],
      ["Income", "Revenue", decimal(report!.revenue)],
      ["Income", "Expenses", decimal(report!.expenses)],
      ["Income", "Net result", decimal(report!.profit)],
      ...data.ledger.accounts.map((a) => [
        "Trial balance",
        a.code + " " + a.name,
        decimal(s.balances.get(a.id) ?? 0n),
      ]),
      ["Balance sheet", "As of", to],
      ["Balance sheet", "Assets", decimal(s.assets)],
      ["Balance sheet", "Liabilities", decimal(s.liabilities)],
      ["Balance sheet", "Equity", decimal(s.equity)],
      ["Balance sheet", "Accumulated result", decimal(s.profit)],
      ...snapshot.sales.invoices.map((i) => [
        "Receivables",
        i.number ?? i.id,
        decimal(units(i.total) - units(i.paid) - units(i.credited ?? "0")),
        i.due_date,
      ]),
      ...s.bills.map((e) => [
        "Payables",
        e.reference,
        decimal(units(e.amount ?? "0") - units(e.paid ?? "0")),
        e.due_date ?? "",
      ]),
      ...snapshot.operations.lots.map((l) => [
        "Inventory",
        l.code,
        l.remaining_value ?? "",
        l.remaining,
      ]),
      ...report.profitByProduct.map((p) => [
        "Product gross contribution",
        p.name,
        decimal(p.revenue - p.cost),
        String(p.quantity),
      ]),
      ["Cash movement", "Opening", decimal(report.cashOpening)],
      ...report.cashMovements.map((j) => [
        "Cash movement",
        j.reference,
        decimal(j.net),
        j.date,
      ]),
      ...cashFlowCsv(cashFlow(data, from, to)),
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
    a.download = "caneflow-financial-report.csv";
    a.click();
    URL.revokeObjectURL(url);
  }
  const date = to;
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
    <div className="operations financial-report">
      <div className="sales-title">
        <div>
          <p className="eyebrow">SOCANE · INTERNAL PILOT</p>
          <h1>
            {view === "overview" ? "Business overview" : "Financial reports"}
          </h1>
          <p>
            {name} · period {from} to {to} · balances at {to}
          </p>
        </div>
        <div className="sales-actions">
          <Button variant="outline" onClick={load} disabled={loading}>
            Refresh reports
          </Button>
          <Button
            variant="outline"
            disabled={!s}
            onClick={() => window.print()}
          >
            Print / save PDF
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
            These figures come from one consistent database snapshot. Income and
            cash movements use the selected period. Balance sheet, ageing and
            stock use the end date, including reversals at their posting dates.
            Financial setup still requires accountant review.
          </p>
        </div>
      </div>
      <div className="panel sales-panel">
        <div className="ops-form-grid">
          <label>
            Report from
            <input
              type="date"
              required
              value={from}
              max={to}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label>
            Report to / as of
            <input
              type="date"
              required
              value={to}
              min={from}
              max={new Date().toISOString().slice(0, 10)}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
        </div>
        <p>
          Profit uses both dates. Assets, liabilities and accumulated earnings
          include all entries through the end date.
        </p>
      </div>
      {reportError && (
        <p role="alert" className="form-error">
          {reportError}
        </p>
      )}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {!s || !data || !report || !snapshot ? (
        <p role="status">
          {error ? "Refresh to retry." : "Loading business data…"}
        </p>
      ) : (
        <>
          <div className="ops-metrics">
            {[
              ["Revenue", report.revenue],
              ["Expenses", report.expenses],
              ["Net result", report.profit],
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
          <ReportCharts data={data} from={from} to={to} />
          <div className="ops-columns">
            <section className="panel sales-panel">
              <h2>Income statement</h2>
              <p>
                {from} to {to} · recorded production costs only
              </p>
              <dl className="ops-statement">
                <dt>Revenue</dt>
                <dd>{money(report.revenue)}</dd>
                <dt>Cost of goods sold</dt>
                <dd>
                  {report.cogs === null
                    ? "Configure operations"
                    : money(report.cogs)}
                </dd>
                <dt>Gross result</dt>
                <dd>
                  {report.cogs === null
                    ? "Not available"
                    : money(report.revenue - report.cogs)}
                </dd>
                <dt>Other expenses</dt>
                <dd>
                  {report.cogs === null
                    ? money(report.expenses)
                    : money(report.expenses - report.cogs)}
                </dd>
                <dt>Net result</dt>
                <dd>{money(report.profit)}</dd>
              </dl>
            </section>
            <section className="panel sales-panel">
              <h2>Balance sheet</h2>
              <p>As of {to} · accumulated earnings shown separately</p>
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
              <p>Open documents as of {date}</p>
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
                    {snapshot.sales.invoices
                      .filter(
                        (i) =>
                          i.state === "posted" &&
                          units(i.total) >
                            units(i.paid) + units(i.credited ?? "0"),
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
                          <td>
                            {money(
                              units(i.total) -
                                units(i.paid) -
                                units(i.credited ?? "0"),
                            )}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </section>
            <section className="panel sales-panel">
              <h2>Payables ageing</h2>
              <p>Open bills as of {date}</p>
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
            <h2>Product gross contribution</h2>
            <p>
              {from} to {to} · invoice revenue less linked stock cost. Excludes
              unallocated labour, overhead and taxes. Unlinked sales have no
              captured stock cost.
            </p>
            <p>
              Revenue outside product invoices:{" "}
              {money(
                report.revenue -
                  report.profitByProduct.reduce((n, p) => n + p.revenue, 0n),
              )}
              .{" "}
              {report.cogs !== null && (
                <>
                  COGS outside linked product movements:{" "}
                  {money(
                    report.cogs -
                      report.profitByProduct.reduce((n, p) => n + p.cost, 0n),
                  )}
                  .
                </>
              )}
            </p>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Net bottles</th>
                    <th>Revenue</th>
                    <th>Linked stock cost</th>
                    <th>Gross contribution</th>
                  </tr>
                </thead>
                <tbody>
                  {report.profitByProduct.map((p) => (
                    <tr key={p.id}>
                      <td>{p.name}</td>
                      <td>{String(p.quantity)}</td>
                      <td>{money(p.revenue)}</td>
                      <td>{money(p.cost)}</td>
                      <td>{money(p.revenue - p.cost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <Suspense
            fallback={<p role="status">Loading manufacturing performance…</p>}
          >
            <Performance data={data.operations} from={from} to={to} />
          </Suspense>
          <CashFlow
            data={data}
            connection={connection}
            from={from}
            to={to}
            onReload={load}
          />
          <section className="panel sales-panel">
            <h2>Cash movement schedule</h2>
            <p>
              Mapped cash, bank and mobile money accounts · {from} to {to}.
              Internal transfers net to zero. This schedule is not a classified
              statutory cash flow statement.
            </p>
            <p>
              Opening {money(report.cashOpening)} · Net movement{" "}
              {money(report.cashMovements.reduce((n, j) => n + j.net, 0n))} ·
              Closing{" "}
              {money(
                report.cashOpening +
                  report.cashMovements.reduce((n, j) => n + j.net, 0n),
              )}
            </p>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Reference</th>
                    <th>Net GHS</th>
                  </tr>
                </thead>
                <tbody>
                  {report.cashMovements.map((j) => (
                    <tr key={j.id}>
                      <td>{j.date}</td>
                      <td>{j.reference}</td>
                      <td>{money(j.net)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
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
                  {[...snapshot.ledger.journals]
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
