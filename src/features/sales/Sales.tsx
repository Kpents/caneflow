import LocationPicker from "../operations/LocationPicker";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { NavLink } from "react-router-dom";
import { Plus, RefreshCw, Printer, ArrowRight } from "lucide-react";
import { Button } from "../../components/ui/button";
import { Logo } from "../../components/Logo";
import type { CompanyAccess } from "../accounting/api";
import { decimal, exactMoney, units } from "../accounting/ledger";
import type { SalesConnection } from "./api";
import type { SalesState, Customer, Product, Invoice } from "./model";
import { lineTotal, outstanding } from "./model";
import {
  menuFlavours,
  menuPrices,
  menuSizes,
  menuSource,
  passionPrices,
  sizeLabel,
} from "./menu";
import "./sales.css";
const today = () => new Date().toISOString().slice(0, 10);
const money = (s: string) => exactMoney(units(s));
export function SalesLanding() {
  return (
    <>
      <p className="eyebrow">FROM FRESH PRESS TO CUSTOMER</p>
      <h1>Sales & invoicing</h1>
      <section className="panel sales-panel">
        <Logo className="auth-logo" />
        <h2>Your sales workspace is ready</h2>
        <p>
          Sign in to maintain customers, review products and prepare development
          invoices. Company records are private.
        </p>
        <Button asChild>
          <NavLink to="/workspace?view=sales">
            Open sales workspace <ArrowRight size={16} />
          </NavLink>
        </Button>
      </section>
      <section className="panel sales-panel">
        <h2>SoCane menu reference</h2>
        <p>{menuFlavours.join(" · ")}</p>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Size</th>
                <th>All flavours & fruit juices</th>
                <th>Hello Passion</th>
              </tr>
            </thead>
            <tbody>
              {menuSizes.map((ml, i) => (
                <tr key={ml}>
                  <td>{sizeLabel(ml)}</td>
                  <td>GHS {menuPrices[i]}</td>
                  <td>GHS {passionPrices[i]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted">
          Public menu reference · prices need staff review before use. Hello
          Passion has seasonal pricing.{" "}
          <a href={menuSource} target="_blank" rel="noreferrer">
            View source menu
          </a>
        </p>
      </section>
    </>
  );
}
type FormState = {
  kind: "customer" | "product" | "draft";
  id: string;
  record?: Customer | Product | Invoice;
};
type ActionState = {
  kind: "post" | "receipt" | "cancel" | "discard" | "reverse_receipt";
  id: string;
  version?: number;
  invoiceId?: string;
};
export default function Sales({
  connection,
  company,
}: {
  connection: SalesConnection;
  company: CompanyAccess;
}) {
  const [data, setData] = useState<SalesState | null>(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("Invoices"),
    [search, setSearch] = useState(""),
    [form, setForm] = useState<FormState | null>(null),
    [action, setAction] = useState<ActionState | null>(null),
    [selected, setSelected] = useState("");
  const keys = useRef(new Map<string, string>());
  const finance = ["administrator", "accountant"].includes(company.role);
  async function refresh() {
    setBusy(true);
    setError("");
    try {
      setData(await connection.read());
    } catch (e) {
      setData(null);
      setError(e instanceof Error ? e.message : "Unable to load sales.");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    let active = true;
    setData(null);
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
  async function save(command: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    const serialized = JSON.stringify(command);
    let key = keys.current.get(serialized);
    if (!key) {
      key = crypto.randomUUID();
      keys.current.set(serialized, key);
    }
    let committed = false;
    try {
      await connection.command(key, command);
      committed = true;
      setForm(null);
      setAction(null);
      setNotice("Saved to the development workspace.");
      setData(await connection.read());
    } catch (e) {
      if (committed) {
        setData(null);
        setError(
          "Saved successfully, but refresh failed. Reload sales before continuing.",
        );
      } else setError(e instanceof Error ? e.message : "Unable to save.");
    } finally {
      setBusy(false);
    }
  }
  const invoice = data?.invoices.find((i) => i.id === selected);
  const query = search.toLowerCase();
  function open(
    kind: FormState["kind"],
    record?: Customer | Product | Invoice,
  ) {
    setAction(null);
    setForm({ kind, id: record?.id ?? crypto.randomUUID(), record });
    setError("");
    setNotice("");
  }
  return (
    <div className="sales-workspace">
      <div className="sales-title">
        <div>
          <p className="eyebrow">SOCANE · CUSTOMER TO CASH</p>
          <h1>Sales & invoicing</h1>
          <p>
            {company.name} · {company.role}
          </p>
        </div>
        <Button variant="outline" onClick={refresh} disabled={busy}>
          <RefreshCw size={14} />
          Reload sales
        </Button>
      </div>
      <div className="accounting-notice">
        <div>
          <b>Development sales workspace</b>
          <p>
            Staff maintain the data here. Posted development invoices create
            balanced ledger entries. Tax rules and production books are not
            approved. Documents are labelled for development.
          </p>
        </div>
      </div>
      {data && (
        <p className="ops-hint">
          {data.inventory_enabled
            ? "Stock control is enabled. Posting requires linked, unexpired finished stock and records its cost of goods sold."
            : "Stock control is not yet enabled. Configure Operational setup before the full staff pilot; current sales post revenue and receipts only."}
        </p>
      )}
      {error && (
        <p className="form-error notice" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      {!data ? (
        <p role="status">
          {error ? "Reload sales to try again." : "Loading sales…"}
        </p>
      ) : (
        <>
          <div className="accounting-summary">
            <div>
              <span>Customers</span>
              <b>{data.customers.filter((c) => c.active).length}</b>
              <small>active customer records</small>
            </div>
            <div>
              <span>Reviewed products</span>
              <b>
                {data.products.filter((p) => p.active).length} /{" "}
                {data.products.length}
              </b>
              <small>active variants</small>
            </div>
            <div>
              <span>Draft invoices</span>
              <b>{data.invoices.filter((i) => i.state === "draft").length}</b>
            </div>
            <div>
              <span>Outstanding · posted</span>
              <b>
                {money(
                  decimal(
                    data.invoices
                      .filter((i) => i.state === "posted")
                      .reduce((s, i) => s + outstanding(i), 0n),
                  ),
                )}
              </b>
            </div>
          </div>
          <div className="sales-nav" aria-label="Sales sections">
            {[
              "Invoices",
              "Customers",
              "Products",
              ...(finance ? ["Account setup"] : []),
            ].map((t) => (
              <Button
                key={t}
                variant={t === tab ? "default" : "outline"}
                aria-pressed={t === tab}
                onClick={() => {
                  setTab(t);
                  setForm(null);
                  setAction(null);
                  setSearch("");
                  setSelected("");
                }}
                disabled={busy}
              >
                {t}
              </Button>
            ))}
          </div>
          {tab !== "Account setup" && (
            <div className="sales-toolbar">
              <label>
                Search {tab.toLowerCase()}
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
              {(tab !== "Products" || finance) && (
                <Button
                  onClick={() =>
                    open(
                      tab === "Invoices"
                        ? "draft"
                        : tab === "Customers"
                          ? "customer"
                          : "product",
                    )
                  }
                  disabled={busy}
                >
                  <Plus size={14} />
                  {tab === "Invoices"
                    ? "New draft"
                    : tab === "Customers"
                      ? "Add customer"
                      : "Add product"}
                </Button>
              )}
            </div>
          )}
          {form && (
            <SalesForm
              key={form.id + "-" + form.kind}
              form={form}
              data={data}
              busy={busy}
              onSave={save}
              onClose={() => setForm(null)}
            />
          )}
          {action && (
            <form
              className="panel sales-form"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                save({
                  action: action.kind,
                  id: action.id,
                  ...(action.version !== undefined
                    ? { version: action.version }
                    : {}),
                  ...(action.invoiceId ? { invoice_id: action.invoiceId } : {}),
                  ...(action.kind === "post"
                    ? { location_id: f.get("location_id") }
                    : {}),
                  ...(action.kind === "receipt"
                    ? {
                        date: f.get("date"),
                        amount: f.get("amount"),
                        method: f.get("method"),
                        reference: f.get("reference"),
                      }
                    : ["cancel", "reverse_receipt"].includes(action.kind)
                      ? { date: f.get("date"), reason: f.get("reason") }
                      : {}),
                });
              }}
            >
              <h2>
                {action.kind === "post"
                  ? "Post development invoice"
                  : action.kind === "receipt"
                    ? "Record development receipt"
                    : action.kind === "discard"
                      ? "Discard draft"
                      : action.kind === "cancel"
                        ? "Cancel posted invoice"
                        : "Reverse receipt"}
              </h2>
              <p>
                {action.kind === "post"
                  ? "This assigns an invoice number and posts receivables and revenue. Saved prices are checked again by the server."
                  : action.kind === "receipt"
                    ? "Record money already received. This does not collect or transfer money."
                    : action.kind === "discard"
                      ? "The draft stays in history as cancelled and creates no ledger entry."
                      : "This posts an equal and opposite entry in an open fiscal period. The original record stays in history."}
              </p>
              <fieldset disabled={busy}>
                {action.kind === "post" && data.inventory_enabled && (
                  <LocationPicker
                    locations={data.locations}
                    label="Sale stock location"
                  />
                )}
                {!["post", "discard"].includes(action.kind) && (
                  <label>
                    Date
                    <input
                      name="date"
                      type="date"
                      defaultValue={today()}
                      required
                    />
                  </label>
                )}
                {action.kind === "receipt" ? (
                  <>
                    <label>
                      Amount (GHS)
                      <input
                        name="amount"
                        inputMode="decimal"
                        pattern="(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?"
                        required
                      />
                    </label>
                    <label>
                      Received into
                      <select name="method">
                        <option value="cash">Cash</option>
                        <option value="bank">Bank</option>
                        <option value="mobile_money">Mobile money</option>
                      </select>
                    </label>
                    <label>
                      Receipt reference
                      <input name="reference" maxLength={80} required />
                    </label>
                  </>
                ) : (
                  ["cancel", "reverse_receipt"].includes(action.kind) && (
                    <label>
                      Reason
                      <input name="reason" maxLength={400} required />
                    </label>
                  )
                )}
                <div className="sales-actions">
                  <Button type="submit">
                    {busy
                      ? "Saving…"
                      : "Confirm " + action.kind.replaceAll("_", " ")}
                  </Button>
                  <Button
                    variant="ghost"
                    type="button"
                    onClick={() => setAction(null)}
                  >
                    Back
                  </Button>
                </div>
              </fieldset>
            </form>
          )}
          {tab === "Invoices" && (
            <>
              <section className="panel sales-panel">
                <h2>Invoices</h2>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Invoice</th>
                        <th>Customer</th>
                        <th>Date / due</th>
                        <th>State</th>
                        <th>Total / outstanding</th>
                        <th>Review</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.invoices
                        .filter((i) =>
                          `${i.number ?? "Draft"} ${i.customer_snapshot.name}`
                            .toLowerCase()
                            .includes(query),
                        )
                        .map((i) => (
                          <tr key={i.id}>
                            <td>{i.number ?? `Draft · ${i.id.slice(0, 8)}`}</td>
                            <td>{i.customer_snapshot.name}</td>
                            <td>
                              {i.invoice_date}
                              <br />
                              <small>{i.due_date}</small>
                            </td>
                            <td>
                              <span className="badge">
                                {i.state === "posted"
                                  ? outstanding(i) === 0n
                                    ? "Settled"
                                    : units(i.paid) > 0n
                                      ? "Part paid"
                                      : "Outstanding"
                                  : i.state}
                              </span>
                            </td>
                            <td>
                              {money(i.total)}
                              <br />
                              <small>
                                {i.state === "posted"
                                  ? money(decimal(outstanding(i)))
                                  : "—"}
                              </small>
                            </td>
                            <td>
                              <Button
                                variant="outline"
                                disabled={busy}
                                onClick={() => {
                                  setSelected(i.id);
                                  setForm(null);
                                  setAction(null);
                                }}
                              >
                                View invoice
                              </Button>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
                {!data.invoices.length && (
                  <p className="empty">
                    No invoices yet. Add a customer and review products, then
                    create your first draft.
                  </p>
                )}
              </section>
              {invoice && (
                <>
                  <div className="sales-actions">
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => window.print()}
                    >
                      <Printer size={14} />
                      Print / save PDF
                    </Button>
                    {invoice.state === "draft" && (
                      <>
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() => open("draft", invoice)}
                        >
                          Edit draft
                        </Button>
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() =>
                            setAction({ kind: "discard", id: invoice.id })
                          }
                        >
                          Discard draft
                        </Button>
                        {finance && (
                          <Button
                            disabled={busy}
                            onClick={() =>
                              setAction({
                                kind: "post",
                                id: invoice.id,
                                version: invoice.version,
                              })
                            }
                          >
                            Post invoice
                          </Button>
                        )}
                      </>
                    )}
                    {finance && invoice.state === "posted" && (
                      <>
                        <Button
                          disabled={busy || outstanding(invoice) === 0n}
                          onClick={() =>
                            setAction({
                              kind: "receipt",
                              id: crypto.randomUUID(),
                              invoiceId: invoice.id,
                            })
                          }
                        >
                          Record receipt
                        </Button>
                        <Button
                          variant="outline"
                          disabled={
                            busy ||
                            units(invoice.paid) > 0n ||
                            units(invoice.credited ?? "0") > 0n
                          }
                          onClick={() =>
                            setAction({ kind: "cancel", id: invoice.id })
                          }
                        >
                          Cancel invoice
                        </Button>
                      </>
                    )}
                  </div>
                  <article className="panel sales-print">
                    <div className="invoice-brand">
                      <Logo className="invoice-logo" />
                      <div>
                        <h2>SoCane</h2>
                        <p>Development invoice · {invoice.state}</p>
                        <b>{invoice.number ?? "DRAFT — UNNUMBERED"}</b>
                      </div>
                    </div>
                    <p className="invoice-warning">
                      DEVELOPMENT ONLY · NOT A TAX INVOICE · DO NOT SEND FOR
                      PAYMENT
                    </p>
                    <div className="invoice-details">
                      <div>
                        <h3>Bill to</h3>
                        <b>{invoice.customer_snapshot.name}</b>
                        <p>
                          {invoice.customer_snapshot.email}
                          <br />
                          {invoice.customer_snapshot.phone}
                          <br />
                          {invoice.customer_snapshot.address}
                        </p>
                      </div>
                      <div>
                        <p>Invoice date: {invoice.invoice_date}</p>
                        <p>Due date: {invoice.due_date}</p>
                        <p>
                          Currency: GHS · {invoice.pricing ?? "retail"} pricing
                        </p>
                      </div>
                    </div>
                    <div className="table-scroll">
                      <table>
                        <thead>
                          <tr>
                            <th>Product</th>
                            <th>Quantity</th>
                            <th>Unit price</th>
                            <th>Amount</th>
                          </tr>
                        </thead>
                        <tbody>
                          {invoice.lines.map((l, i) => (
                            <tr key={i}>
                              <td>
                                {l.name} · {sizeLabel(l.size_ml)}
                                <br />
                                <small>{l.sku}</small>
                              </td>
                              <td>{l.quantity}</td>
                              <td>{money(l.price)}</td>
                              <td>{money(l.total)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="invoice-totals">
                      <p>
                        Total <b>{money(invoice.total)}</b>
                      </p>
                      <p>
                        Net collected after refunds <b>{money(invoice.paid)}</b>
                      </p>
                      <p>
                        Credit allowances{" "}
                        <b>{money(invoice.credited ?? "0")}</b>
                      </p>
                      <p>
                        Outstanding{" "}
                        <b>
                          {invoice.state === "posted"
                            ? money(decimal(outstanding(invoice)))
                            : "—"}
                        </b>
                      </p>
                    </div>
                    <p>
                      Tax treatment: unconfigured. No statutory tax calculation
                      included.
                    </p>
                    <p className="invoice-notes">{invoice.notes}</p>
                    <p className="muted">
                      Prepared in the SoCane development workspace.{" "}
                      {data.inventory_enabled
                        ? "Stock and material costs are linked to posting; drafts do not move stock."
                        : "Stock control is not enabled; this invoice records revenue and receipts only."}
                    </p>
                  </article>
                  <section className="panel sales-panel">
                    <h3>Receipt history</h3>
                    {!data.receipts.some(
                      (r) => r.invoice_id === invoice.id,
                    ) && <p>No receipts recorded.</p>}
                    {data.receipts
                      .filter((r) => r.invoice_id === invoice.id)
                      .map((r) => (
                        <div className="receipt-row" key={r.id}>
                          <span>
                            {r.receipt_date} · {r.method.replaceAll("_", " ")} ·{" "}
                            {r.reference}
                            <br />
                            {money(r.amount)} ·{" "}
                            {r.reversal_id ? "Reversed" : "Posted"}
                          </span>
                          {finance && !r.reversal_id && (
                            <Button
                              variant="outline"
                              disabled={busy}
                              onClick={() =>
                                setAction({ kind: "reverse_receipt", id: r.id })
                              }
                            >
                              Reverse receipt
                            </Button>
                          )}
                        </div>
                      ))}
                  </section>
                </>
              )}
            </>
          )}
          {tab === "Customers" && (
            <section className="panel sales-panel">
              <h2>Customer directory</h2>
              <p>
                Enter customer details your team is authorized to hold. Records
                stay within this company.
              </p>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Contact</th>
                      <th>Address</th>
                      <th>Status</th>
                      <th>Edit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.customers
                      .filter((c) =>
                        `${c.name} ${c.email} ${c.phone}`
                          .toLowerCase()
                          .includes(query),
                      )
                      .map((c) => (
                        <tr key={c.id}>
                          <td>{c.name}</td>
                          <td>
                            {c.email}
                            <br />
                            {c.phone}
                          </td>
                          <td>{c.address}</td>
                          <td>{c.active ? "Active" : "Inactive"}</td>
                          <td>
                            <Button
                              variant="outline"
                              disabled={busy}
                              onClick={() => open("customer", c)}
                            >
                              Edit customer
                            </Button>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
              {!data.customers.length && (
                <p className="empty">
                  No customer records yet. Your team can add them here.
                </p>
              )}
            </section>
          )}
          {tab === "Products" && (
            <section className="panel sales-panel">
              <h2>Products & prices</h2>
              <p>
                Each size is a separate variant. Imported menu prices start
                inactive until reviewed. Active variants can be invoiced.
                Deactivate discontinued items to preserve history.
              </p>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>SKU / product</th>
                      <th>Size</th>
                      <th>Price</th>
                      <th>Status</th>
                      {finance && <th>Review</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {data.products
                      .filter((p) =>
                        `${p.name} ${p.sku}`.toLowerCase().includes(query),
                      )
                      .map((p) => (
                        <tr key={p.id}>
                          <td>
                            <b>{p.name}</b>
                            <br />
                            <small>{p.sku}</small>
                          </td>
                          <td>{sizeLabel(p.size_ml)}</td>
                          <td>
                            {money(p.price)}
                            <br />
                            <small>
                              Wholesale:{" "}
                              {p.wholesale_price
                                ? money(p.wholesale_price)
                                : "Not configured"}
                            </small>
                          </td>
                          <td>
                            {p.active
                              ? "Reviewed / active"
                              : "Needs review / inactive"}
                          </td>
                          {finance && (
                            <td>
                              <Button
                                variant="outline"
                                disabled={busy}
                                onClick={() => open("product", p)}
                              >
                                Edit product
                              </Button>
                            </td>
                          )}
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          {tab === "Account setup" && finance && (
            <form
              key={JSON.stringify(data.settings)}
              className="panel sales-form"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                save({
                  action: "settings",
                  id: company.id,
                  ...Object.fromEntries(f),
                });
              }}
            >
              <h2>Sales account mappings</h2>
              <p>
                An administrator must review these before posting. Mappings
                freeze after the first posted invoice. No production tax
                configuration is implied.
              </p>
              <fieldset
                disabled={
                  busy ||
                  company.role !== "administrator" ||
                  data.invoices.some((i) => i.journal_id !== null)
                }
              >
                {(
                  [
                    "receivable",
                    "revenue",
                    "cash",
                    "bank",
                    "mobile_money",
                  ] as const
                ).map((k) => (
                  <label key={k}>
                    {k.replaceAll("_", " ")} account
                    <select
                      name={k}
                      defaultValue={data.settings?.[k] ?? ""}
                      required
                    >
                      <option value="">Choose an account</option>
                      {data.accounts
                        .filter(
                          (a) =>
                            a.kind === (k === "revenue" ? "Revenue" : "Asset"),
                        )
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.code} · {a.name}
                          </option>
                        ))}
                    </select>
                  </label>
                ))}
                <Button type="submit">Save account mappings</Button>
              </fieldset>
            </form>
          )}
        </>
      )}
    </div>
  );
}
function SalesForm({
  form,
  data,
  busy,
  onSave,
  onClose,
}: {
  form: FormState;
  data: SalesState;
  busy: boolean;
  onSave: (c: Record<string, unknown>) => Promise<void>;
  onClose: () => void;
}) {
  const existing = form.record;
  const draft = existing as Invoice | undefined;
  const [pricing, setPricing] = useState<"retail" | "wholesale">(
    draft?.pricing ?? "retail",
  );
  const [lines, setLines] = useState(() =>
    form.kind === "draft" && draft
      ? draft.lines.map((l) => ({
          product_id: l.product_id,
          quantity: l.quantity,
        }))
      : [{ product_id: "", quantity: "1" }],
  );
  let estimate = "";
  try {
    estimate = money(
      decimal(
        lines.reduce(
          (s, l) =>
            s +
            units(
              lineTotal(
                (pricing === "wholesale"
                  ? data.products.find((p) => p.id === l.product_id)
                      ?.wholesale_price
                  : data.products.find((p) => p.id === l.product_id)?.price) ??
                  "0",
                l.quantity,
              ),
            ),
          0n,
        ),
      ),
    );
  } catch {
    estimate = "Check quantities";
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const common = {
      action: form.kind,
      id: form.id,
      version: existing?.version ?? 0,
    };
    if (form.kind === "draft")
      onSave({
        ...common,
        customer_id: f.get("customer_id"),
        pricing,
        date: f.get("date"),
        due_date: f.get("due_date"),
        notes: f.get("notes"),
        lines,
      });
    else if (form.kind === "customer")
      onSave({
        ...common,
        name: f.get("name"),
        email: f.get("email"),
        phone: f.get("phone"),
        address: f.get("address"),
        active: f.get("active") === "on",
      });
    else
      onSave({
        ...common,
        name: f.get("name"),
        sku: f.get("sku"),
        size_ml: Number(f.get("size_ml")),
        price: f.get("price"),
        wholesale_price: String(f.get("wholesale_price") ?? "").trim() || null,
        active: f.get("active") === "on",
      });
  }
  const customer = existing as Customer | undefined,
    product = existing as Product | undefined;
  return (
    <form className="panel sales-form" onSubmit={submit}>
      <h2>
        {existing ? "Edit" : "New"}{" "}
        {form.kind === "draft" ? "invoice draft" : form.kind}
      </h2>
      <fieldset disabled={busy}>
        {form.kind === "draft" ? (
          <>
            <label>
              Customer
              <select
                name="customer_id"
                aria-label="Customer"
                defaultValue={draft?.customer_id ?? ""}
                required
              >
                <option value="">Choose active customer</option>
                {data.customers
                  .filter((c) => c.active)
                  .map((c) => (
                    <option value={c.id} key={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Price list
              <select
                aria-label="Invoice price list"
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
              Invoice date
              <input
                type="date"
                name="date"
                defaultValue={draft?.invoice_date ?? today()}
                required
              />
            </label>
            <label>
              Due date
              <input
                type="date"
                name="due_date"
                defaultValue={draft?.due_date ?? today()}
                required
              />
            </label>
            <div className="sales-lines">
              <h3>Products</h3>
              {lines.map((l, i) => (
                <div className="sales-line" key={i}>
                  <label>
                    Product {i + 1}
                    <select
                      aria-label={`Product ${i + 1}`}
                      value={l.product_id}
                      onChange={(e) =>
                        setLines(
                          lines.map((x, n) =>
                            n === i ? { ...x, product_id: e.target.value } : x,
                          ),
                        )
                      }
                      required
                    >
                      <option value="">Choose reviewed product</option>
                      {data.products
                        .filter((p) => p.active)
                        .map((p) => (
                          <option value={p.id} key={p.id}>
                            {p.name} · {sizeLabel(p.size_ml)} ·{" "}
                            {pricing === "wholesale"
                              ? p.wholesale_price
                                ? money(p.wholesale_price)
                                : "Wholesale unset"
                              : money(p.price)}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    Quantity {i + 1}
                    <input
                      inputMode="numeric"
                      pattern="[1-9][0-9]{0,5}"
                      value={l.quantity}
                      onChange={(e) =>
                        setLines(
                          lines.map((x, n) =>
                            n === i ? { ...x, quantity: e.target.value } : x,
                          ),
                        )
                      }
                      required
                    />
                  </label>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={`Remove line ${i + 1}`}
                    disabled={lines.length === 1}
                    onClick={() => setLines(lines.filter((_, n) => n !== i))}
                  >
                    Remove
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                disabled={lines.length >= 50}
                onClick={() =>
                  setLines([...lines, { product_id: "", quantity: "1" }])
                }
              >
                Add line
              </Button>
              <p>
                Current catalogue estimate: <b>{estimate}</b>. Saving uses
                current server prices.
              </p>
            </div>
            <label className="sales-wide">
              Notes
              <textarea
                name="notes"
                maxLength={500}
                defaultValue={draft?.notes}
              />
            </label>
          </>
        ) : (
          <>
            <label>
              Name
              <input
                name="name"
                required
                maxLength={150}
                defaultValue={
                  (existing as Customer | Product | undefined)?.name
                }
              />
            </label>
            {form.kind === "customer" ? (
              <>
                <label>
                  Email
                  <input
                    name="email"
                    type="email"
                    maxLength={254}
                    defaultValue={customer?.email}
                  />
                </label>
                <label>
                  Phone
                  <input
                    name="phone"
                    maxLength={50}
                    defaultValue={customer?.phone}
                  />
                </label>
                <label className="sales-wide">
                  Address
                  <textarea
                    name="address"
                    maxLength={500}
                    defaultValue={customer?.address}
                  />
                </label>
              </>
            ) : (
              <>
                <label>
                  SKU
                  <input
                    name="sku"
                    required
                    pattern="[A-Z0-9-]{1,40}"
                    maxLength={40}
                    defaultValue={product?.sku}
                  />
                </label>
                <label>
                  Size (ml)
                  <input
                    name="size_ml"
                    type="number"
                    min={1}
                    max={100000}
                    step={1}
                    required
                    defaultValue={product?.size_ml ?? 250}
                  />
                </label>
                <label>
                  Price (GHS)
                  <input
                    name="price"
                    inputMode="decimal"
                    pattern="(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?"
                    required
                    defaultValue={product?.price}
                  />
                </label>
                <label>
                  Wholesale price (GHS, optional)
                  <input
                    name="wholesale_price"
                    inputMode="decimal"
                    pattern="(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?"
                    defaultValue={product?.wholesale_price ?? ""}
                  />
                </label>
                {product?.source && (
                  <p className="sales-wide muted">
                    Imported reference: {product.source}
                  </p>
                )}
              </>
            )}
            <label className="sales-check">
              <input
                type="checkbox"
                name="active"
                defaultChecked={
                  (existing as Customer | Product | undefined)?.active ??
                  form.kind === "customer"
                }
              />
              {form.kind === "product"
                ? "I reviewed this price; activate variant"
                : "Active customer"}
            </label>
          </>
        )}
        <div className="sales-actions sales-wide">
          <Button type="submit">
            {busy
              ? "Saving…"
              : form.kind === "draft"
                ? "Save draft"
                : "Save " + form.kind}
          </Button>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
