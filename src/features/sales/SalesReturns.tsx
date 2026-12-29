import LocationPicker from "../operations/LocationPicker";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "../../components/ui/button";
import type { CompanyAccess } from "../accounting/api";
import {
  decimal,
  units,
  exactMoney as formatMoney,
} from "../accounting/ledger";
import { csvText } from "../../lib/csv";
import type { SalesConnection } from "./api";
import { outstanding, type SalesState, type SalesReturn } from "./model";
import "./sales.css";
import "../operations/operations.css";
const today = () => new Date().toISOString().slice(0, 10);
const exactMoney = (value: string) => formatMoney(units(value));
export default function SalesReturns({
  connection,
  company,
}: {
  connection: SalesConnection;
  company: CompanyAccess;
}) {
  const [data, setData] = useState<SalesState | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [invoiceId, setInvoiceId] = useState(""),
    [quantities, setQuantities] = useState<Record<string, string>>({}),
    [sourceIndexes, setSourceIndexes] = useState<Record<string, string>>({}),
    [disposition, setDisposition] = useState(""),
    [correcting, setCorrecting] = useState<SalesReturn | null>(null),
    [recordId, setRecordId] = useState(() => crypto.randomUUID());
  const keys = useRef(new Map<string, string>()),
    finance = ["administrator", "accountant"].includes(company.role);
  useEffect(() => {
    let active = true;
    connection
      .read()
      .then((d) => {
        if (active) setData(d);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [connection]);
  async function reload() {
    setBusy(true);
    setError("");
    try {
      setData(await connection.read());
      setInvoiceId("");
      setCorrecting(null);
    } catch (e) {
      setData(null);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const invoice = data?.invoices.find((i) => i.id === invoiceId),
    activeReturns = (data?.returns ?? []).filter((r) => !r.reversal_id);
  const products = invoice
    ? [...new Set(invoice.lines.map((l) => l.product_id))].map((id) => {
        const line = invoice.lines.find((l) => l.product_id === id)!;
        const sold = invoice.lines
            .filter((l) => l.product_id === id)
            .reduce((n, l) => n + Number(l.quantity), 0),
          returned = activeReturns
            .filter((r) => r.invoice_id === invoice.id)
            .flatMap((r) => r.lines)
            .filter((l) => l.product_id === id)
            .reduce((n, l) => n + Number(l.quantity), 0);
        return { ...line, remaining: sold - returned };
      })
    : [];
  let total = 0n,
    invalid = "";
  try {
    for (const p of products) {
      const q = quantities[p.product_id] ?? "0";
      if (!/^(0|[1-9]\d{0,5})$/.test(q) || Number(q) > p.remaining)
        throw Error("Use whole quantities within the remaining sold amount.");
      const source = data?.return_sources?.find(
        (s) =>
          s.invoice_id === invoiceId &&
          s.product_id === p.product_id &&
          String(s.source_index) === sourceIndexes[p.product_id],
      );
      if (Number(q) > 0 && (!source || Number(q) > Number(source.remaining)))
        throw Error(
          "Select the inspected original batch and stay within its remaining sold quantity.",
        );
      total += units(p.price) * BigInt(q);
    }
  } catch (e) {
    invalid = (e as Error).message;
  }
  const due = invoice ? outstanding(invoice) : 0n,
    refund = total > due ? total - due : 0n;
  if (invoice && total > units(invoice.total) - units(invoice.credited ?? "0"))
    invalid =
      "This return overlaps existing credits. Review the allowance before returning these goods.";
  async function act(command: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    let committed = false;
    const serialized = JSON.stringify(command);
    if (!keys.current.has(serialized))
      keys.current.set(serialized, crypto.randomUUID());
    try {
      await connection.returnCommand(keys.current.get(serialized)!, command);
      committed = true;
      setInvoiceId("");
      setCorrecting(null);
      setQuantities({});
      setRecordId(crypto.randomUUID());
      setNotice(
        "Return record saved. No external payment or transfer was initiated.",
      );
      setData(await connection.read());
      keys.current.delete(serialized);
    } catch (e) {
      if (committed) setData(null);
      setError(
        (committed
          ? "Saved, but refresh failed. Reload before continuing. "
          : "") + (e as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!invoice || invalid || total <= 0n) return;
    const f = Object.fromEntries(new FormData(e.currentTarget));
    await act({
      action: "return",
      id: recordId,
      invoice_id: invoice.id,
      date: f.date,
      reference: f.reference,
      reason: f.reason,
      disposition,
      location_id: f.location_id,
      method: refund > 0n ? f.method : null,
      expected_due: decimal(due),
      expected_refund: decimal(refund),
      confirmed: true,
      lines: products
        .filter((p) => Number(quantities[p.product_id] ?? 0) > 0)
        .map((p) => ({
          product_id: p.product_id,
          quantity: quantities[p.product_id],
          source_index: Number(sourceIndexes[p.product_id]),
        })),
    });
  }
  async function correct(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!correcting) return;
    await act({
      action: "reverse_return",
      id: correcting.id,
      ...Object.fromEntries(new FormData(e.currentTarget)),
    });
  }
  function exportCsv() {
    if (!data) return;
    const rows = [
      [
        "Reference",
        "Invoice",
        "Date",
        "Disposition",
        "Credit",
        "Refund",
        "Method",
        "Status",
        "Reason",
      ],
      ...(data.returns ?? []).map((r) => [
        r.reference,
        data.invoices.find((i) => i.id === r.invoice_id)?.number ??
          r.invoice_id,
        r.date,
        r.disposition,
        r.amount,
        r.refund,
        r.method ?? "",
        r.reversal_id ? "Corrected" : "Recorded",
        r.reason,
      ]),
    ];
    const url = URL.createObjectURL(
      new Blob(
        ["\uFEFF" + rows.map((r) => r.map(csvText).join(",")).join("\r\n")],
        { type: "text/csv;charset=utf-8" },
      ),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "caneflow-sales-returns.csv";
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="operations">
      <div className="sales-title">
        <div>
          <p className="eyebrow">SOCANE · DEVELOPMENT SALES</p>
          <h1>Sales returns & refunds</h1>
          <p>
            {company.name} · {company.role}
          </p>
        </div>
        <div className="sales-actions">
          <Button
            disabled={busy}
            variant="outline"
            onClick={() => void reload()}
          >
            Reload returns
          </Button>
          <Button
            disabled={!data || busy}
            variant="outline"
            onClick={exportCsv}
          >
            Export returns CSV
          </Button>
        </div>
      </div>
      <div className="accounting-notice">
        <p>
          Finance records inspected customer returns and refunds already paid.
          Original invoice prices and sold-lot costs are retained. Restock only
          approved, usable goods; expired or unsafe goods must be discarded.
          This records development accounting and initiates no payment.
          Production posting stays locked.
        </p>
      </div>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!data ? (
        <p role="status">
          {error ? "Reload returns to retry." : "Loading returns…"}
        </p>
      ) : (
        <>
          {finance && !correcting && (
            <section className="panel sales-panel">
              <h2>Record inspected return</h2>
              <div className="ops-form-grid">
                <label>
                  Original posted invoice
                  <select
                    value={invoiceId}
                    disabled={busy}
                    onChange={(e) => {
                      setInvoiceId(e.target.value);
                      setQuantities({});
                      setSourceIndexes({});
                      setDisposition("");
                      setRecordId(crypto.randomUUID());
                      setError("");
                    }}
                  >
                    <option value="">Choose the original invoice</option>
                    {data.invoices
                      .filter((i) => i.state === "posted")
                      .map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.number ?? i.id} · {i.customer_snapshot.name}
                        </option>
                      ))}
                  </select>
                </label>
              </div>
              {invoice && (
                <form className="planning-editor" onSubmit={save}>
                  <fieldset disabled={busy}>
                    {disposition === "restock" && (
                      <LocationPicker
                        locations={data.locations}
                        label="Return restock location"
                      />
                    )}
                    <p>
                      Original invoice: {exactMoney(invoice.total)} · net
                      collected: {exactMoney(invoice.paid)} · prior credits:{" "}
                      {exactMoney(invoice.credited ?? "0")} · outstanding:{" "}
                      {exactMoney(decimal(due))}
                    </p>
                    <div className="ops-form-grid">
                      {products.map((p) => (
                        <div key={p.product_id}>
                          <label>
                            Original sold batch for {p.sku}
                            <select
                              required={
                                Number(quantities[p.product_id] ?? 0) > 0
                              }
                              value={sourceIndexes[p.product_id] ?? ""}
                              onChange={(e) =>
                                setSourceIndexes({
                                  ...sourceIndexes,
                                  [p.product_id]: e.target.value,
                                })
                              }
                            >
                              <option value="">
                                Choose inspected original batch
                              </option>
                              {data.return_sources
                                ?.filter(
                                  (s) =>
                                    s.invoice_id === invoiceId &&
                                    s.product_id === p.product_id &&
                                    Number(s.remaining) > 0,
                                )
                                .map((s) => (
                                  <option
                                    key={s.source_index}
                                    value={s.source_index}
                                  >
                                    {s.code} · {s.remaining} remaining · expiry{" "}
                                    {s.expiry ?? "not set"}
                                  </option>
                                ))}
                            </select>
                          </label>
                          <label key={p.product_id}>
                            Return quantity: {p.name} ({p.remaining} remaining)
                            <input
                              aria-label={`Return quantity for ${p.sku}`}
                              inputMode="numeric"
                              value={quantities[p.product_id] ?? "0"}
                              onChange={(e) =>
                                setQuantities({
                                  ...quantities,
                                  [p.product_id]: e.target.value,
                                })
                              }
                            />
                          </label>
                        </div>
                      ))}
                      <label>
                        Inspection decision
                        <select
                          required
                          value={disposition}
                          onChange={(e) => setDisposition(e.target.value)}
                        >
                          <option value="">Choose inspected disposition</option>
                          <option value="restock">
                            Restock approved usable goods
                          </option>
                          <option value="discard">
                            Discard returned goods
                          </option>
                        </select>
                      </label>
                      <label>
                        Return date
                        <input
                          required
                          name="date"
                          type="date"
                          min={invoice.invoice_date}
                          max={today()}
                          defaultValue={today()}
                        />
                      </label>
                      <label>
                        Return reference
                        <input required name="reference" maxLength={80} />
                      </label>
                      {refund > 0n && (
                        <label>
                          Actual refund method
                          <select required name="method">
                            <option value="">Choose method already paid</option>
                            <option value="cash">Cash</option>
                            <option value="bank">Bank</option>
                            <option value="mobile_money">Mobile money</option>
                          </select>
                        </label>
                      )}
                    </div>
                    <label>
                      Return and inspection reason
                      <textarea
                        required
                        name="reason"
                        minLength={3}
                        maxLength={400}
                      />
                    </label>
                    {invalid && <p role="alert">{invalid}</p>}
                    <p>
                      <b>Customer credit: {exactMoney(decimal(total))}</b> ·
                      reduces unpaid balance by{" "}
                      {exactMoney(decimal(total - refund))} ·{" "}
                      <b>refund already paid: {exactMoney(decimal(refund))}</b>
                    </p>
                    <p>
                      Select the inspected original batch. Use separate return
                      records for multiple batches of the same product. Original
                      sale cost is allocated by the server. Restocked goods
                      receive new traceable lots with the original expiry.
                      Discarded goods do not re-enter usable stock or reverse
                      the original cost of goods sold. A return must follow the
                      latest stock and invoice settlement/correction dates.
                    </p>
                    <label className="sales-check">
                      <input type="checkbox" required /> I inspected the goods
                      and reviewed quantities, credit and the exact refund
                      already paid. No statutory tax credit note is being
                      issued.
                    </label>
                    <div className="sales-actions">
                      <Button type="submit" disabled={!!invalid || total <= 0n}>
                        Record reviewed return
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => setInvoiceId("")}
                      >
                        Cancel return
                      </Button>
                    </div>
                  </fieldset>
                </form>
              )}
            </section>
          )}
          {finance && correcting && (
            <section className="panel sales-panel">
              <h2>Correct return: {correcting.reference}</h2>
              <form className="planning-editor" onSubmit={correct}>
                <fieldset disabled={busy}>
                  <p>
                    This reverses the linked credit, stock cost and any refund
                    bookkeeping together. It does not recover money from the
                    customer. Verify the actual correction first; used returned
                    stock blocks correction until downstream movements are
                    reversed. Correct later returns first.
                  </p>
                  <div className="ops-form-grid">
                    <label>
                      Correction date
                      <input
                        required
                        name="date"
                        type="date"
                        min={correcting.date}
                        max={today()}
                        defaultValue={today()}
                      />
                    </label>
                  </div>
                  <label>
                    Correction reason
                    <textarea
                      required
                      name="reason"
                      minLength={3}
                      maxLength={400}
                    />
                  </label>
                  <label className="sales-check">
                    <input type="checkbox" required /> I reviewed the original
                    return and actual refund correction.
                  </label>
                  <div className="sales-actions">
                    <Button type="submit">
                      Record linked return correction
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setCorrecting(null)}
                    >
                      Cancel correction
                    </Button>
                  </div>
                </fieldset>
              </form>
            </section>
          )}
          {!finance && (
            <p>
              Sales can review return and refund history. An administrator or
              accountant records inspected returns and corrections.
            </p>
          )}
          <section className="panel sales-panel">
            <h2>Return history</h2>
            {(data.returns ?? []).length === 0 ? (
              <p>No customer returns recorded.</p>
            ) : (
              (data.returns ?? []).map((r) => (
                <article className="accounting-notice" key={r.id}>
                  <div>
                    <h3>
                      {r.reference} · {r.reversal_id ? "Corrected" : "Recorded"}
                    </h3>
                    <p>
                      {r.date} ·{" "}
                      {data.invoices.find((i) => i.id === r.invoice_id)
                        ?.number ?? r.invoice_id}{" "}
                      · {r.disposition}
                    </p>
                    <p>
                      Credit {exactMoney(r.amount)} · refund{" "}
                      {exactMoney(r.refund)} {r.method ?? ""}
                      {r.cost !== null
                        ? ` · recovered stock cost ${exactMoney(r.cost)}`
                        : ""}
                    </p>
                    <p>{r.reason}</p>
                    <ul>
                      {r.lines.map((l) => (
                        <li key={l.product_id}>
                          {data.products.find((p) => p.id === l.product_id)
                            ?.name ?? l.product_id}
                          : {l.quantity} bottles · {exactMoney(l.amount)}
                        </li>
                      ))}
                    </ul>
                    <details>
                      <summary>Trace for {r.reference}</summary>
                      <p>
                        Return {r.id} · linked credit {r.credit_id} · movement{" "}
                        {r.event_id}
                      </p>
                      {r.refund_journal_id && (
                        <p>Refund journal {r.refund_journal_id}</p>
                      )}
                      {r.lines
                        .flatMap((l) => l.allocations ?? [])
                        .map((a) => (
                          <p key={a.source_index}>
                            Original lot {a.source_lot} →{" "}
                            {a.return_lot ?? "discarded"} · {a.quantity} bottles
                            · {exactMoney(a.cost)}
                          </p>
                        ))}
                    </details>
                    {finance && !r.reversal_id && (
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          setCorrecting(r);
                          setInvoiceId("");
                          setError("");
                        }}
                      >
                        Correct {r.reference}
                      </Button>
                    )}
                  </div>
                </article>
              ))
            )}
          </section>
        </>
      )}
    </div>
  );
}
