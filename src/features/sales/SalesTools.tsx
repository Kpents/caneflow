import LocationPicker from "../operations/LocationPicker";
import {
  useEffect,
  useRef,
  useState,
  lazy,
  Suspense,
  type FormEvent,
} from "react";
import { Button } from "../../components/ui/button";
import { Logo } from "../../components/Logo";
import { decimal, units, exactMoney } from "../accounting/ledger";
import type { CompanyAccess } from "../accounting/api";
import type { SalesConnection } from "./api";
import {
  lineTotal,
  outstanding,
  type SalesState,
  type SalesSchedule,
  type CreditNote,
} from "./model";
import "./sales.css";
import "../operations/operations.css";
const today = () => new Date().toISOString().slice(0, 10);
const RecurringAutomation = lazy(() => import("./RecurringAutomation"));
const titles = {
  pos: "Point of sale",
  recurring: "Recurring invoice drafts",
  credits: "Credit allowances",
};
export default function SalesTools({
  connection,
  company,
  view,
}: {
  connection: SalesConnection;
  company: CompanyAccess;
  view: keyof typeof titles;
}) {
  const [data, setData] = useState<SalesState | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [customer, setCustomer] = useState(""),
    [pricing, setPricing] = useState<"retail" | "wholesale">("retail"),
    [method, setMethod] = useState("cash"),
    [cart, setCart] = useState([{ product_id: "", quantity: "1" }]),
    [schedule, setSchedule] = useState<SalesSchedule | null>(null),
    [invoiceId, setInvoiceId] = useState(""),
    [reversal, setReversal] = useState<CreditNote | null>(null),
    [printInvoice, setPrintInvoice] = useState(""),
    [printCredit, setPrintCredit] = useState("");
  const keys = useRef(new Map<string, string>()),
    ids = useRef(new Map<string, string>());
  const [checkoutIds, setCheckoutIds] = useState(() => ({
      id: crypto.randomUUID(),
      invoice_id: crypto.randomUUID(),
      receipt_id: crypto.randomUUID(),
    })),
    [creditId, setCreditId] = useState(() => crypto.randomUUID());
  const finance = ["administrator", "accountant"].includes(company.role);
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
  async function run(c: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    const serialized = JSON.stringify(c);
    let key = keys.current.get(serialized);
    if (!key) {
      key = crypto.randomUUID();
      keys.current.set(serialized, key);
    }
    let committed = false;
    try {
      const id = await connection.workflow(key, c);
      committed = true;
      setData(await connection.read());
      keys.current.delete(serialized);
      setNotice(
        c.action === "checkout"
          ? "Sale, stock cost and received payment recorded together."
          : c.action === "schedule_generate"
            ? "Invoice draft generated. Review and post it separately in Sales."
            : "Saved with a linked audit record.",
      );
      return id;
    } catch (e) {
      if (committed) setData(null);
      setError(
        (committed
          ? "Saved, but refresh failed. Reload before continuing. "
          : "") +
          (e instanceof Error ? e.message : "Unable to record sales workflow"),
      );
    } finally {
      setBusy(false);
    }
  }
  function rowTotal(
    lines: { product_id: string; quantity: string }[],
    channel: string,
  ) {
    if (!data) return 0n;
    return lines.reduce((sum, l) => {
      const p = data.products.find((p) => p.id === l.product_id);
      if (!p) throw new Error("Choose an active product for each line.");
      const price = channel === "wholesale" ? p.wholesale_price : p.price;
      if (!price)
        throw new Error(
          "Wholesale price is not configured for a selected product.",
        );
      return sum + units(lineTotal(price, l.quantity));
    }, 0n);
  }
  let total = 0n,
    cartError = "";
  try {
    total = rowTotal(cart, pricing);
  } catch (e) {
    cartError = (e as Error).message;
  }
  const selected = data?.invoices.find((i) => i.id === invoiceId),
    paidInvoice = data?.invoices.find((i) => i.id === printInvoice),
    checkout = data?.checkouts?.find((c) => c.invoice_id === printInvoice),
    credit = data?.credits?.find((c) => c.id === printCredit);
  function lineEditor(
    lines: { product_id: string; quantity: string }[],
    change: (x: { product_id: string; quantity: string }[]) => void,
    channel: string,
  ) {
    return (
      <div className="ops-rows">
        {lines.map((l, n) => (
          <div className="ops-input-row" key={n}>
            <label>
              Product {n + 1}
              <select
                aria-label={`Sales workflow product ${n + 1}`}
                required
                value={l.product_id}
                onChange={(e) =>
                  change(
                    lines.map((x, i) =>
                      i === n ? { ...x, product_id: e.target.value } : x,
                    ),
                  )
                }
              >
                <option value="">Choose reviewed product</option>
                {data?.products
                  .filter((p) => p.active)
                  .map((p) => (
                    <option
                      key={p.id}
                      value={p.id}
                      disabled={lines.some(
                        (x, i) => i !== n && x.product_id === p.id,
                      )}
                    >
                      {p.name} · {p.size_ml} ml ·{" "}
                      {channel === "wholesale"
                        ? (p.wholesale_price ?? "wholesale unset")
                        : p.price}{" "}
                      GHS
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Quantity {n + 1}
              <input
                aria-label={`Sales workflow quantity ${n + 1}`}
                required
                inputMode="numeric"
                pattern="[1-9][0-9]{0,5}"
                value={l.quantity}
                onChange={(e) =>
                  change(
                    lines.map((x, i) =>
                      i === n ? { ...x, quantity: e.target.value } : x,
                    ),
                  )
                }
              />
            </label>
            <Button
              type="button"
              variant="ghost"
              disabled={lines.length === 1}
              onClick={() => change(lines.filter((_, i) => i !== n))}
            >
              Remove sales line {n + 1}
            </Button>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          disabled={lines.length >= 50}
          onClick={() => change([...lines, { product_id: "", quantity: "1" }])}
        >
          Add sales line
        </Button>
      </div>
    );
  }
  async function checkoutSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (cartError || total <= 0n) return;
    const form = e.currentTarget,
      f = Object.fromEntries(new FormData(form));
    const result = await run({
      ...checkoutIds,
      action: "checkout",
      ...f,
      date: today(),
      customer_id: customer,
      pricing,
      method,
      lines: cart,
      expected_total: decimal(total),
    });
    if (result) {
      setPrintInvoice(result);
      setPrintCredit("");
      setCheckoutIds({
        id: crypto.randomUUID(),
        invoice_id: crypto.randomUUID(),
        receipt_id: crypto.randomUUID(),
      });
      setCart([{ product_id: "", quantity: "1" }]);
      form.reset();
    }
  }
  function newSchedule(s?: SalesSchedule) {
    setSchedule(
      s
        ? structuredClone(s)
        : {
            id: crypto.randomUUID(),
            name: "",
            customer_id: "",
            pricing: "retail",
            lines: [{ product_id: "", quantity: "1" }],
            starts_on: today(),
            next_date: today(),
            ends_on: null,
            interval_months: 1,
            anchor_day: Number(today().slice(-2)),
            terms_days: 7,
            active: true,
            version: 0,
          },
    );
  }
  async function saveSchedule(e: FormEvent) {
    e.preventDefault();
    if (!schedule) return;
    if (await run({ ...schedule, action: "schedule_save" })) setSchedule(null);
  }
  async function generate(s: SalesSchedule) {
    const k = s.id + ":" + s.version;
    if (!ids.current.has(k)) ids.current.set(k, crypto.randomUUID());
    await run({
      action: "schedule_generate",
      id: s.id,
      version: s.version,
      invoice_id: ids.current.get(k),
    });
  }
  async function creditSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget));
    if (reversal) {
      if (await run({ action: "reverse_credit", id: reversal.id, ...f }))
        setReversal(null);
    } else if (selected) {
      if (
        await run({
          action: "credit",
          id: creditId,
          invoice_id: selected.id,
          expected_due: decimal(outstanding(selected)),
          ...f,
        })
      ) {
        setPrintCredit(creditId);
        setPrintInvoice("");
        setCreditId(crypto.randomUUID());
      }
    }
  }
  return (
    <div className="operations">
      <div className="sales-title">
        <div>
          <p className="eyebrow">SOCANE · DEVELOPMENT SALES</p>
          <h1>{titles[view]}</h1>
          <p>{company.name} · GHS · tax treatment unconfigured</p>
        </div>
        <div className="sales-actions">
          <Button
            variant="outline"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                setData(await connection.read());
                setError("");
              } catch (e) {
                setData(null);
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Reload sales tools
          </Button>
          {view === "recurring" && (
            <Button disabled={busy || !data} onClick={() => newSchedule()}>
              New recurring schedule
            </Button>
          )}
        </div>
      </div>
      <div className="accounting-notice">
        <p>
          {view === "pos"
            ? "Record money already received. No bank transfer or mobile money charge is initiated. Checkout posts today’s invoice, stock cost and receipt atomically. Cash can include change; electronic receipts must equal the total."
            : view === "credits"
              ? "Commercial credit allowances reduce unpaid receivables and sales revenue. They do not restock goods or issue refunds. Reverse the credit note before cancelling its invoice."
              : "Schedules generate one due invoice draft per action using current reviewed prices. Nothing is automatically posted, sent or charged. Month-end schedules retain their original day where the month permits."}{" "}
          Production posting remains locked.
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
          {error ? "Reload to retry." : "Loading sales tools…"}
        </p>
      ) : (
        <>
          {view === "pos" && (
            <section className="panel sales-panel">
              <h2>Record a paid sale</h2>
              {!data.inventory_enabled && (
                <p className="form-error">
                  An administrator must configure stock control before checkout.
                </p>
              )}
              <form className="planning-editor" onSubmit={checkoutSubmit}>
                <LocationPicker
                  locations={data.locations}
                  label="Checkout stock location"
                />
                <fieldset disabled={busy || !data.inventory_enabled}>
                  <div className="ops-form-grid">
                    <label>
                      Customer
                      <select
                        required
                        value={customer}
                        onChange={(e) => setCustomer(e.target.value)}
                      >
                        <option value="">Choose an active customer</option>
                        {data.customers
                          .filter((c) => c.active)
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      Price list
                      <select
                        value={pricing}
                        onChange={(e) =>
                          setPricing(e.target.value as "retail" | "wholesale")
                        }
                      >
                        <option value="retail">Retail</option>
                        <option value="wholesale">Wholesale</option>
                      </select>
                    </label>
                    <label>
                      Payment method
                      <select
                        value={method}
                        onChange={(e) => setMethod(e.target.value)}
                      >
                        <option value="cash">Cash</option>
                        <option value="bank">Bank</option>
                        <option value="mobile_money">Mobile money</option>
                      </select>
                    </label>
                    <label>
                      Received amount GHS
                      <input
                        name="tendered"
                        required
                        inputMode="decimal"
                        pattern="(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?"
                      />
                    </label>
                    <label>
                      Payment / sale reference
                      <input name="reference" required maxLength={80} />
                    </label>
                  </div>
                  {lineEditor(cart, setCart, pricing)}
                  <p>{cartError || "Total " + exactMoney(total)}</p>
                  <label className="sales-check">
                    <input type="checkbox" required /> I confirm this payment
                    was received and the cart total has been reviewed.
                  </label>
                  <Button
                    disabled={busy || !!cartError || total <= 0n}
                    type="submit"
                  >
                    Record paid checkout
                  </Button>
                </fieldset>
              </form>
            </section>
          )}
          {view === "recurring" && (
            <>
              {company.role === "administrator" && (
                <Suspense
                  fallback={<p role="status">Loading automation controls…</p>}
                >
                  <RecurringAutomation connection={connection} />
                </Suspense>
              )}
              {schedule && (
                <section className="panel sales-panel">
                  <h2>
                    {schedule.version ? "Edit" : "New"} recurring schedule
                  </h2>
                  <form className="planning-editor" onSubmit={saveSchedule}>
                    <fieldset disabled={busy}>
                      <div className="ops-form-grid">
                        <label>
                          Schedule name
                          <input
                            required
                            maxLength={150}
                            value={schedule.name}
                            onChange={(e) =>
                              setSchedule({ ...schedule, name: e.target.value })
                            }
                          />
                        </label>
                        <label>
                          Recurring customer
                          <select
                            required
                            value={schedule.customer_id}
                            onChange={(e) =>
                              setSchedule({
                                ...schedule,
                                customer_id: e.target.value,
                              })
                            }
                          >
                            <option value="">Choose customer</option>
                            {data.customers
                              .filter((c) => c.active)
                              .map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                          </select>
                        </label>
                        <label>
                          Recurring price list
                          <select
                            value={schedule.pricing}
                            onChange={(e) =>
                              setSchedule({
                                ...schedule,
                                pricing: e.target.value as
                                  "retail" | "wholesale",
                              })
                            }
                          >
                            <option value="retail">Retail</option>
                            <option value="wholesale">Wholesale</option>
                          </select>
                        </label>
                        <label>
                          First occurrence
                          <input
                            required
                            type="date"
                            value={schedule.starts_on}
                            disabled={data.occurrences?.some(
                              (o) => o.schedule_id === schedule.id,
                            )}
                            onChange={(e) =>
                              setSchedule({
                                ...schedule,
                                starts_on: e.target.value,
                              })
                            }
                          />
                        </label>
                        <label>
                          Every months
                          <input
                            required
                            type="number"
                            min={1}
                            max={12}
                            value={schedule.interval_months}
                            disabled={data.occurrences?.some(
                              (o) => o.schedule_id === schedule.id,
                            )}
                            onChange={(e) =>
                              setSchedule({
                                ...schedule,
                                interval_months: Number(e.target.value),
                              })
                            }
                          />
                        </label>
                        <label>
                          Last occurrence (optional)
                          <input
                            type="date"
                            min={schedule.starts_on}
                            value={schedule.ends_on ?? ""}
                            onChange={(e) =>
                              setSchedule({
                                ...schedule,
                                ends_on: e.target.value || null,
                              })
                            }
                          />
                        </label>
                        <label>
                          Payment terms days
                          <input
                            required
                            type="number"
                            min={0}
                            max={365}
                            value={schedule.terms_days}
                            onChange={(e) =>
                              setSchedule({
                                ...schedule,
                                terms_days: Number(e.target.value),
                              })
                            }
                          />
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={schedule.active}
                            onChange={(e) =>
                              setSchedule({
                                ...schedule,
                                active: e.target.checked,
                              })
                            }
                          />{" "}
                          Schedule active
                        </label>
                      </div>
                      {lineEditor(
                        schedule.lines,
                        (x) => setSchedule({ ...schedule, lines: x }),
                        schedule.pricing,
                      )}
                      <div className="sales-actions">
                        <Button type="submit">Save recurring schedule</Button>
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() => setSchedule(null)}
                        >
                          Close schedule editor
                        </Button>
                      </div>
                    </fieldset>
                  </form>
                </section>
              )}
              {data.schedules?.map((s) => (
                <section className="panel sales-panel" key={s.id}>
                  <h2>{s.name}</h2>
                  <p>
                    {data.customers.find((c) => c.id === s.customer_id)?.name} ·{" "}
                    {s.pricing} · every {s.interval_months} month(s) · next{" "}
                    {s.next_date} · {s.active ? "Active" : "Paused / ended"}
                  </p>
                  <div className="sales-actions">
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => newSchedule(s)}
                    >
                      Edit {s.name}
                    </Button>
                    <Button
                      disabled={
                        busy || !s.active || s.next_date > today() || !!schedule
                      }
                      onClick={() => void generate(s)}
                    >
                      Generate next draft for {s.name}
                    </Button>
                  </div>
                  <p>
                    {data.occurrences?.filter((o) => o.schedule_id === s.id)
                      .length ?? 0}{" "}
                    drafts generated. Use Sales to review each draft before
                    posting.
                  </p>
                </section>
              ))}
              {!data.schedules?.length && (
                <p>No recurring schedules recorded.</p>
              )}
            </>
          )}
          {view === "credits" && (
            <>
              {finance && (
                <section className="panel sales-panel">
                  <h2>
                    {reversal
                      ? "Reverse credit " + reversal.reference
                      : "Record a credit allowance"}
                  </h2>
                  <form className="planning-editor" onSubmit={creditSubmit}>
                    <fieldset disabled={busy}>
                      <div className="ops-form-grid">
                        {!reversal && (
                          <>
                            <label>
                              Invoice to credit
                              <select
                                required
                                value={invoiceId}
                                onChange={(e) => setInvoiceId(e.target.value)}
                              >
                                <option value="">
                                  Choose unpaid posted invoice
                                </option>
                                {data.invoices
                                  .filter(
                                    (i) =>
                                      i.state === "posted" &&
                                      outstanding(i) > 0n,
                                  )
                                  .map((i) => (
                                    <option key={i.id} value={i.id}>
                                      {i.number} · {i.customer_snapshot.name} ·{" "}
                                      {decimal(outstanding(i))} due
                                    </option>
                                  ))}
                              </select>
                            </label>
                            <label>
                              Credit amount GHS
                              <input
                                name="amount"
                                required
                                inputMode="decimal"
                                pattern="(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?"
                              />
                            </label>
                            <label>
                              Credit reference
                              <input name="reference" required maxLength={80} />
                            </label>
                          </>
                        )}
                        <label>
                          {reversal ? "Reversal date" : "Credit date"}
                          <input
                            name="date"
                            required
                            type="date"
                            min={reversal?.date ?? selected?.invoice_date}
                            max={today()}
                            defaultValue={today()}
                          />
                        </label>
                        <label>
                          Reviewed reason
                          <textarea
                            name="reason"
                            required
                            minLength={3}
                            maxLength={500}
                          />
                        </label>
                      </div>
                      <div className="sales-actions">
                        <Button type="submit">
                          {reversal
                            ? "Confirm credit reversal"
                            : "Post credit allowance"}
                        </Button>
                        {reversal && (
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() => setReversal(null)}
                          >
                            Cancel credit correction
                          </Button>
                        )}
                      </div>
                    </fieldset>
                  </form>
                </section>
              )}
              <section className="panel sales-panel">
                <h2>Credit note history</h2>
                {data.credits?.map((c) => (
                  <article key={c.id} className="accounting-notice">
                    <div>
                      <b>
                        {c.reference} · {exactMoney(units(c.amount))} ·{" "}
                        {c.reversal_id ? "Reversed" : "Posted"}
                      </b>
                      <p>
                        {c.date} ·{" "}
                        {
                          data.invoices.find((i) => i.id === c.invoice_id)
                            ?.number
                        }{" "}
                        · {c.reason}
                      </p>
                      <div className="sales-actions">
                        <Button
                          variant="outline"
                          onClick={() => {
                            setPrintCredit(c.id);
                            setPrintInvoice("");
                          }}
                        >
                          Preview {c.reference}
                        </Button>
                        {data.returns?.some((r) => r.credit_id === c.id) && (
                          <a href="#/workspace?view=returns">
                            Review linked stock return
                          </a>
                        )}
                        {finance &&
                          !c.reversal_id &&
                          !data.returns?.some((r) => r.credit_id === c.id) && (
                            <Button
                              variant="outline"
                              disabled={busy}
                              onClick={() => setReversal(c)}
                            >
                              Reverse {c.reference}
                            </Button>
                          )}
                      </div>
                    </div>
                  </article>
                ))}
                {!data.credits?.length && <p>No credit allowances recorded.</p>}
              </section>
            </>
          )}
          {(paidInvoice || credit) && (
            <>
              <Button variant="outline" onClick={() => window.print()}>
                Print development receipt / note
              </Button>
              <article className="panel sales-print">
                <Logo className="invoice-logo" />
                <h2>
                  {paidInvoice
                    ? "Development POS receipt"
                    : "Development credit allowance"}
                </h2>
                <p>DEVELOPMENT ONLY · NOT A TAX DOCUMENT · INTERNAL REVIEW</p>
                {paidInvoice && (
                  <>
                    <p>
                      {paidInvoice.number} · {paidInvoice.invoice_date} ·{" "}
                      {paidInvoice.state} · {paidInvoice.customer_snapshot.name}
                    </p>
                    <div className="table-scroll">
                      <table>
                        <thead>
                          <tr>
                            <th>Product</th>
                            <th>Quantity</th>
                            <th>Amount GHS</th>
                          </tr>
                        </thead>
                        <tbody>
                          {paidInvoice.lines.map((l, i) => (
                            <tr key={i}>
                              <td>
                                {l.name} · {l.size_ml} ml
                              </td>
                              <td>{l.quantity}</td>
                              <td>{l.total}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <p>
                      Total {exactMoney(units(paidInvoice.total))} · Recorded
                      receipts {exactMoney(units(paidInvoice.paid))}
                    </p>
                    <p>
                      {checkout?.method} · Tendered {checkout?.tendered} · Cash
                      change {checkout?.change}
                    </p>
                  </>
                )}
                {credit && (
                  <>
                    <p>
                      {credit.reference} · {credit.date} ·{" "}
                      {credit.reversal_id ? "REVERSED" : "POSTED"}
                    </p>
                    <p>
                      Invoice{" "}
                      {
                        data.invoices.find((i) => i.id === credit.invoice_id)
                          ?.number
                      }
                    </p>
                    <p>{credit.reason}</p>
                    <p>Credit {exactMoney(units(credit.amount))}</p>
                    <p>No stock return or refund is recorded by this note.</p>
                  </>
                )}
              </article>
            </>
          )}
        </>
      )}
    </div>
  );
}
