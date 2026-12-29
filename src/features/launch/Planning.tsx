import LocationPicker from "../operations/LocationPicker";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "../../components/ui/button";
import { units, exactMoney } from "../accounting/ledger";
import type { OperationsConnection } from "../operations/api";
import {
  multiplyQuantity,
  type BusinessState,
  type OperationsState,
} from "../operations/model";
import { reportAt } from "../operations/reports";
import type { SalesConnection } from "../sales/api";
import type { SalesState } from "../sales/model";
import type {
  DocumentKind,
  PlanningConnection,
  PlanningDocument,
  PlanningLine,
} from "./planning-api";
import "../operations/operations.css";
const today = () => new Date().toISOString().slice(0, 10);
const titles: Record<DocumentKind, string> = {
  quotation: "Quotations",
  purchase_order: "Purchase orders",
  production_order: "Production orders",
  budget: "Budgets vs actual",
};
export default function Planning({
  connection,
  operations,
  sales,
  kind,
}: {
  connection: PlanningConnection;
  operations: OperationsConnection;
  sales: SalesConnection;
  kind: DocumentKind;
}) {
  const [docs, setDocs] = useState<PlanningDocument[]>([]),
    [ops, setOps] = useState<OperationsState | null>(null),
    [sale, setSale] = useState<SalesState | null>(null),
    [business, setBusiness] = useState<BusinessState | null>(null),
    [draft, setDraft] = useState<PlanningDocument | null>(null),
    [convert, setConvert] = useState<PlanningDocument | null>(null),
    [lines, setLines] = useState<PlanningLine[]>([]),
    [actual, setActual] = useState<Record<string, string>>({}),
    [cancel, setCancel] = useState<PlanningDocument | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const keys = useRef(new Map<string, string>());
  useEffect(() => {
    let active = true;
    Promise.all([
      connection.read(),
      kind === "quotation"
        ? Promise.resolve({
            suppliers: [],
            items: [],
            lots: [],
            recipes: [],
            events: [],
            settings: null,
            accounts: [],
            products: [],
          } as OperationsState)
        : operations.read(),
      kind === "quotation" ? sales.read() : Promise.resolve(null),
      kind === "budget" ? operations.business() : Promise.resolve(null),
    ])
      .then(([d, o, s, b]) => {
        if (active) {
          setDocs(d);
          setOps(o);
          setSale(s);
          setBusiness(b);
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [connection, operations, sales, kind]);
  async function command(c: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    const text = JSON.stringify(c);
    let key = keys.current.get(text);
    if (!key) {
      key = crypto.randomUUID();
      keys.current.set(text, key);
    }
    let saved = false;
    try {
      await connection.command(key, c);
      saved = true;
      setDraft(null);
      setConvert(null);
      setCancel(null);
      setDocs(await connection.read());
      keys.current.delete(text);
      setNotice(
        c.action === "convert"
          ? "Converted once. Review the linked transaction in its workspace."
          : "Document saved with an audit record.",
      );
      if (kind === "budget") setBusiness(await operations.business());
    } catch (e) {
      if (saved) setDocs([]);
      setError(
        (saved ? "Saved; refresh the workspace before continuing. " : "") +
          (e instanceof Error ? e.message : "Unable to save"),
      );
    } finally {
      setBusy(false);
    }
  }
  function start(d?: PlanningDocument) {
    setConvert(null);
    setCancel(null);
    setError("");
    setDraft(
      d
        ? structuredClone(d)
        : {
            id: crypto.randomUUID(),
            kind,
            reference: "",
            pricing: "retail",
            date: today(),
            valid_until: today(),
            party_id: null,
            party_snapshot: null,
            recipe_id: null,
            recipe_snapshot: null,
            quantity: "1",
            lines: [],
            total: null,
            notes: "",
            state: "draft",
            version: 0,
            converted_id: null,
          },
    );
    setLines(
      d
        ? structuredClone(d.lines)
        : [
            {
              key: crypto.randomUUID(),
              quantity: "1",
              unit_cost: "",
              amount: "",
            },
          ],
    );
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (draft)
      void command({
        action: "save",
        ...draft,
        quantity: draft.quantity?.split(".")[0],
        lines,
      });
    if (cancel)
      void command({
        action: "cancel",
        id: cancel.id,
        kind,
        version: cancel.version,
        reason: String(new FormData(e.currentTarget).get("reason")),
      });
    if (convert) {
      const f = Object.fromEntries(new FormData(e.currentTarget));
      void command({
        action: "convert",
        id: convert.id,
        kind,
        version: convert.version,
        result_id: convert.converted_id,
        ...f,
        lines,
        output_quantity: convert.quantity?.split(".")[0],
        inputs: convert.recipe_snapshot?.inputs.map((i) => ({
          item_id: i.item_id,
          quantity: actual[i.item_id] ?? "",
        })),
      });
    }
  }
  function openConvert(d: PlanningDocument) {
    setDraft(null);
    setCancel(null);
    setError("");
    setConvert({ ...d, converted_id: crypto.randomUUID() });
    setLines(d.lines.map((l) => ({ ...l, lot: "", expiry: "" })));
    const quantities: Record<string, string> = {};
    for (const input of d.recipe_snapshot?.inputs ?? [])
      try {
        quantities[input.item_id] = multiplyQuantity(
          input.quantity,
          d.quantity ?? "1",
        );
      } catch {
        quantities[input.item_id] = "";
      }
    setActual(quantities);
  }
  const choices =
    kind === "quotation"
      ? sale?.products
          .filter((p) => p.active)
          .map((p) => ({ id: p.id, name: p.name + " · " + p.size_ml + " ml" }))
      : kind === "budget"
        ? ops?.accounts.filter((a) => ["Revenue", "Expense"].includes(a.kind))
        : ops?.items.filter((i) => i.active);
  return (
    <div className="operations">
      <div className="sales-title">
        <div>
          <p className="eyebrow">SOCANE · REVIEWED PLANNING</p>
          <h1>{titles[kind]}</h1>
          <p>
            Draft → issue →{" "}
            {kind === "budget" ? "compare recorded activity" : "convert once"}.{" "}
            {kind !== "budget"
              ? "Orders do not reserve stock or move money."
              : ""}
          </p>
        </div>
        <Button disabled={busy || !ops} onClick={() => start()}>
          New {kind.replaceAll("_", " ")}
        </Button>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {(draft || convert || cancel) && (
        <section className="panel sales-panel">
          <h2>
            {draft
              ? draft.version
                ? "Edit draft"
                : "New draft"
              : cancel
                ? "Cancel document"
                : "Convert " + convert!.reference}
          </h2>
          <form className="planning-editor" onSubmit={submit}>
            <fieldset disabled={busy}>
              {draft && (
                <>
                  <div className="ops-form-grid">
                    <label>
                      Document reference
                      <input
                        required
                        maxLength={80}
                        value={draft.reference}
                        onChange={(e) =>
                          setDraft({ ...draft, reference: e.target.value })
                        }
                      />
                    </label>
                    {kind === "quotation" && (
                      <label>
                        Quotation price list
                        <select
                          value={draft.pricing ?? "retail"}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              pricing: e.target.value as "retail" | "wholesale",
                            })
                          }
                        >
                          <option value="retail">Retail</option>
                          <option value="wholesale">Wholesale</option>
                        </select>
                      </label>
                    )}
                    <label>
                      {kind === "budget" ? "Budget start" : "Document date"}
                      <input
                        type="date"
                        required
                        value={draft.date}
                        onChange={(e) =>
                          setDraft({ ...draft, date: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      {kind === "budget"
                        ? "Budget end"
                        : kind === "quotation"
                          ? "Valid until"
                          : "Planned completion / delivery"}
                      <input
                        type="date"
                        required
                        min={draft.date}
                        value={draft.valid_until}
                        onChange={(e) =>
                          setDraft({ ...draft, valid_until: e.target.value })
                        }
                      />
                    </label>
                    {["quotation", "purchase_order"].includes(kind) && (
                      <label>
                        {kind === "quotation" ? "Customer" : "Supplier"}
                        <select
                          required
                          value={draft.party_id ?? ""}
                          onChange={(e) =>
                            setDraft({ ...draft, party_id: e.target.value })
                          }
                        >
                          <option value="">
                            Choose{" "}
                            {kind === "quotation" ? "customer" : "supplier"}
                          </option>
                          {(kind === "quotation"
                            ? sale?.customers
                            : ops?.suppliers
                          )
                            ?.filter((p) => p.active)
                            .map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                        </select>
                      </label>
                    )}
                    {kind === "production_order" && (
                      <>
                        <label>
                          Production recipe
                          <select
                            required
                            value={draft.recipe_id ?? ""}
                            onChange={(e) =>
                              setDraft({ ...draft, recipe_id: e.target.value })
                            }
                          >
                            <option value="">Choose recipe</option>
                            {ops?.recipes
                              .filter((r) => r.active)
                              .map((r) => (
                                <option key={r.id} value={r.id}>
                                  {r.name}
                                </option>
                              ))}
                          </select>
                        </label>
                        <label>
                          Planned bottles
                          <input
                            required
                            inputMode="numeric"
                            pattern="[1-9][0-9]{0,5}"
                            value={draft.quantity ?? ""}
                            onChange={(e) =>
                              setDraft({ ...draft, quantity: e.target.value })
                            }
                          />
                        </label>
                      </>
                    )}
                    <label>
                      Planning notes
                      <textarea
                        maxLength={500}
                        value={draft.notes}
                        onChange={(e) =>
                          setDraft({ ...draft, notes: e.target.value })
                        }
                      />
                    </label>
                  </div>
                  {kind !== "production_order" && (
                    <>
                      <div className="ops-rows">
                        {lines.map((l, i) => (
                          <div className="ops-input-row" key={l.key ?? i}>
                            <label>
                              {kind === "budget"
                                ? "Budget account"
                                : "Order item"}{" "}
                              {i + 1}
                              <select
                                aria-label={`Planning item ${i + 1}`}
                                required
                                value={
                                  (kind === "quotation"
                                    ? l.product_id
                                    : kind === "budget"
                                      ? l.account_id
                                      : l.item_id) ?? ""
                                }
                                onChange={(e) =>
                                  setLines(
                                    lines.map((x, n) =>
                                      n === i
                                        ? {
                                            ...x,
                                            [kind === "quotation"
                                              ? "product_id"
                                              : kind === "budget"
                                                ? "account_id"
                                                : "item_id"]: e.target.value,
                                          }
                                        : x,
                                    ),
                                  )
                                }
                              >
                                <option value="">Choose item</option>
                                {choices?.map((x) => (
                                  <option key={x.id} value={x.id}>
                                    {x.name}
                                  </option>
                                ))}
                              </select>
                            </label>
                            {kind !== "budget" && (
                              <label>
                                Quantity {i + 1}
                                <input
                                  required
                                  value={l.quantity ?? ""}
                                  inputMode="decimal"
                                  onChange={(e) =>
                                    setLines(
                                      lines.map((x, n) =>
                                        n === i
                                          ? { ...x, quantity: e.target.value }
                                          : x,
                                      ),
                                    )
                                  }
                                />
                              </label>
                            )}
                            {kind !== "quotation" && (
                              <label>
                                {kind === "budget"
                                  ? "Budget GHS"
                                  : "Unit cost GHS"}{" "}
                                {i + 1}
                                <input
                                  required
                                  inputMode="decimal"
                                  value={
                                    (kind === "budget"
                                      ? l.amount
                                      : l.unit_cost) ?? ""
                                  }
                                  onChange={(e) =>
                                    setLines(
                                      lines.map((x, n) =>
                                        n === i
                                          ? {
                                              ...x,
                                              [kind === "budget"
                                                ? "amount"
                                                : "unit_cost"]: e.target.value,
                                            }
                                          : x,
                                      ),
                                    )
                                  }
                                />
                              </label>
                            )}
                            <Button
                              variant="ghost"
                              type="button"
                              disabled={lines.length === 1}
                              onClick={() =>
                                setLines(lines.filter((_, n) => n !== i))
                              }
                            >
                              Remove line {i + 1}
                            </Button>
                          </div>
                        ))}
                      </div>
                      <Button
                        variant="outline"
                        type="button"
                        disabled={lines.length >= 40}
                        onClick={() =>
                          setLines([
                            ...lines,
                            {
                              key: crypto.randomUUID(),
                              quantity: "1",
                              unit_cost: "",
                              amount: "",
                            },
                          ])
                        }
                      >
                        Add planning line
                      </Button>
                    </>
                  )}
                  {kind === "quotation" && (
                    <p>
                      Drafts use current reviewed product prices. If a quoted
                      price changes or the quotation expires, issue a
                      replacement before conversion. Tax is unconfigured.
                    </p>
                  )}
                </>
              )}
              {convert && (
                <>
                  {["purchase_order", "production_order"].includes(kind) && (
                    <LocationPicker
                      locations={ops?.locations}
                      label={
                        kind === "production_order"
                          ? "Production input and output location"
                          : "Receipt storage location"
                      }
                    />
                  )}
                  <p>
                    {kind === "quotation"
                      ? "Creates an invoice draft for review. It does not post revenue or send a customer invoice."
                      : kind === "purchase_order"
                        ? "Records the entire received order and supplier bill. Enter actual unit costs, batch codes and expiry. Explain cost changes. Partial receiving is not supported."
                        : "Records the entire planned production quantity using actual consumption. A changed recipe requires a replacement order. Partial completion is not supported."}
                  </p>
                  <div className="ops-form-grid">
                    <label>
                      Actual date
                      <input
                        type="date"
                        name="date"
                        required
                        max={today()}
                        defaultValue={today()}
                      />
                    </label>
                    {kind !== "production_order" && (
                      <label>
                        Payment due date
                        <input
                          type="date"
                          name="due_date"
                          required
                          defaultValue={today()}
                        />
                      </label>
                    )}
                    {kind !== "quotation" && (
                      <>
                        <label>
                          Transaction reference
                          <input name="reference" required maxLength={80} />
                        </label>
                        <label>
                          Actual notes / variance explanation
                          <textarea name="notes" maxLength={400} />
                        </label>
                      </>
                    )}
                    {kind === "production_order" && (
                      <>
                        <label>
                          Output batch code
                          <input name="lot" required maxLength={80} />
                        </label>
                        <label>
                          Output expiry
                          <input
                            type="date"
                            name="expiry"
                            required
                            min={today()}
                          />
                        </label>
                        {convert.recipe_snapshot?.inputs.map((i) => (
                          <label key={i.item_id}>
                            Actual{" "}
                            {ops?.items.find((x) => x.id === i.item_id)?.name}
                            <input
                              required
                              inputMode="decimal"
                              value={actual[i.item_id] ?? ""}
                              onChange={(e) =>
                                setActual({
                                  ...actual,
                                  [i.item_id]: e.target.value,
                                })
                              }
                            />
                          </label>
                        ))}
                      </>
                    )}
                  </div>
                  {kind === "purchase_order" && (
                    <div className="ops-rows">
                      {lines.map((l, i) => (
                        <div className="ops-input-row" key={i}>
                          <b>
                            {l.name} · {l.quantity}
                          </b>
                          {(["unit_cost", "lot", "expiry"] as const).map(
                            (k) => (
                              <label key={k}>
                                {k.replace("_", " ")} {i + 1}
                                <input
                                  aria-label={`Receipt ${k} ${i + 1}`}
                                  required={k !== "expiry"}
                                  type={k === "expiry" ? "date" : "text"}
                                  value={l[k] ?? ""}
                                  onChange={(e) =>
                                    setLines(
                                      lines.map((x, n) =>
                                        n === i
                                          ? { ...x, [k]: e.target.value }
                                          : x,
                                      ),
                                    )
                                  }
                                />
                              </label>
                            ),
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
              {cancel && (
                <label>
                  Cancellation reason
                  <input name="reason" minLength={3} maxLength={400} required />
                </label>
              )}
              <div className="sales-actions">
                <Button type="submit">
                  {draft
                    ? "Save planning draft"
                    : cancel
                      ? "Confirm cancellation"
                      : "Confirm conversion"}
                </Button>
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() => {
                    setDraft(null);
                    setConvert(null);
                    setCancel(null);
                  }}
                >
                  Close editor
                </Button>
              </div>
            </fieldset>
          </form>
        </section>
      )}
      {!ops && !error && <p role="status">Loading planning records…</p>}
      {docs
        .filter((d) => d.kind === kind)
        .map((d) => {
          let report: ReturnType<typeof reportAt> | null = null;
          if (kind === "budget" && business)
            report = reportAt(business, d.date, d.valid_until);
          return (
            <section className="panel sales-panel" key={d.id}>
              <div className="sales-title">
                <div>
                  <h2>
                    {d.reference} · {d.state}
                  </h2>
                  <p>
                    {d.date} to {d.valid_until} ·{" "}
                    {d.party_snapshot?.name ??
                      (kind === "production_order"
                        ? d.quantity + " planned bottles"
                        : "Budget")}
                  </p>
                  <p>{d.notes}</p>
                </div>
                <div className="sales-actions">
                  {d.state === "draft" && (
                    <>
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => start(d)}
                      >
                        Edit {d.reference}
                      </Button>
                      <Button
                        disabled={busy || !!draft || !!convert}
                        onClick={() =>
                          void command({
                            action: "issue",
                            id: d.id,
                            kind,
                            version: d.version,
                          })
                        }
                      >
                        Issue {d.reference}
                      </Button>
                    </>
                  )}
                  {d.state === "issued" && kind !== "budget" && (
                    <Button disabled={busy} onClick={() => openConvert(d)}>
                      Convert {d.reference}
                    </Button>
                  )}
                  {["draft", "issued"].includes(d.state) && (
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        setCancel(d);
                        setDraft(null);
                        setConvert(null);
                      }}
                    >
                      Cancel {d.reference}
                    </Button>
                  )}
                </div>
              </div>
              {d.total !== null && kind !== "budget" && (
                <p>
                  Total before unconfigured tax: {exactMoney(units(d.total))}
                </p>
              )}
              {d.state === "converted" && (
                <p>
                  Linked transaction {d.converted_id}. Corrections belong in the
                  transaction workspace; the original order stays converted.
                </p>
              )}
              {kind === "budget" && report && (
                <p>
                  Actual activity through {today()} within the budget dates.
                  Unposted plans are excluded. Positive variance means actual
                  exceeds budget.
                </p>
              )}
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>{kind === "budget" ? "Account" : "Item"}</th>
                      <th>{kind === "budget" ? "Budget GHS" : "Quantity"}</th>
                      {kind === "budget" ? (
                        <>
                          <th>Actual GHS</th>
                          <th>Actual − budget</th>
                        </>
                      ) : (
                        <th>Amount GHS</th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {d.lines.map((l, i) => {
                      let actual = 0n;
                      if (kind === "budget" && report) {
                        for (const j of report.snapshot.ledger.journals.filter(
                          (j) => j.date >= d.date,
                        ))
                          for (const line of j.lines)
                            if (line.accountId === l.account_id)
                              actual +=
                                (units(line.debit) - units(line.credit)) *
                                (l.kind === "Revenue" ? -1n : 1n);
                      }
                      return (
                        <tr key={i}>
                          <td>{l.name}</td>
                          <td>{kind === "budget" ? l.amount : l.quantity}</td>
                          {kind === "budget" ? (
                            <>
                              <td>{exactMoney(actual)}</td>
                              <td>
                                {exactMoney(actual - units(l.amount ?? "0"))}
                              </td>
                            </>
                          ) : (
                            <td>{l.amount}</td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })}
      {!docs.some((d) => d.kind === kind) && ops && (
        <section className="panel sales-panel">
          <p>
            No {titles[kind].toLowerCase()} recorded. Enter reviewed staff plans
            to begin.
          </p>
        </section>
      )}
    </div>
  );
}
