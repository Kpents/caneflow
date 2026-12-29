import { locationName } from "./LocationPicker";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "../../components/ui/button";
import type { CompanyAccess } from "../accounting/api";
import { units, decimal, exactMoney } from "../accounting/ledger";
import { csvText } from "../../lib/csv";
import type { CountConnection, CountState, StockCount } from "./count-api";
import "./operations.css";
const today = () => new Date().toISOString().slice(0, 10),
  money = (value?: string) =>
    value === undefined ? "Restricted" : exactMoney(units(value));
interface Editor {
  id: string;
  version: number;
  reference: string;
  date: string;
  notes: string;
  rows: { lot_id: string; expected_remaining: string; counted: string }[];
}
export default function StockCounts({
  connection,
  company,
}: {
  connection: CountConnection;
  company: CompanyAccess;
}) {
  const [data, setData] = useState<CountState | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [editor, setEditor] = useState<Editor | null>(null),
    [review, setReview] = useState<{
      record: StockCount;
      action: "submit" | "approve" | "cancel" | "reverse";
    } | null>(null),
    [costs, setCosts] = useState<Record<string, string>>({});
  const keys = useRef(new Map<string, string>()),
    admin = company.role === "administrator",
    finance = admin || company.role === "accountant";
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
      setEditor(null);
      setReview(null);
    } catch (e) {
      setData(null);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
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
      await connection.command(keys.current.get(serialized)!, command);
      committed = true;
      setEditor(null);
      setReview(null);
      setCosts({});
      setNotice(
        "Stock count record saved. Only independently approved variances adjust stock and accounting.",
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
  function start(record?: StockCount) {
    setReview(null);
    setError("");
    setEditor(
      record
        ? {
            id: record.id,
            version: record.version,
            reference: record.reference,
            date: record.date,
            notes: record.notes,
            rows: record.lines.map((l) => ({
              lot_id: l.lot_id,
              expected_remaining: l.expected_remaining,
              counted: l.counted,
            })),
          }
        : {
            id: crypto.randomUUID(),
            version: 0,
            reference: "",
            date: today(),
            notes: "",
            rows: [{ lot_id: "", expected_remaining: "", counted: "" }],
          },
    );
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editor) return;
    await act({
      action: "save",
      id: editor.id,
      version: editor.version,
      reference: editor.reference,
      date: editor.date,
      notes: editor.notes,
      lines: editor.rows,
    });
  }
  async function perform(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!review) return;
    const f = Object.fromEntries(new FormData(e.currentTarget));
    await act({
      action: review.action,
      id: review.record.id,
      version: review.record.version,
      ...(review.action === "reverse" ? { date: f.date } : {}),
      ...(review.action !== "submit" ? { reason: f.reason } : {}),
      ...(review.action === "approve"
        ? {
            confirmed: true,
            gain_costs: review.record.lines
              .filter((l) => units(l.counted) > units(l.expected_remaining))
              .map((l) => ({
                lot_id: l.lot_id,
                unit_cost: costs[l.lot_id] ?? "",
              })),
          }
        : {}),
    });
  }
  function openReview(
    record: StockCount,
    action: "submit" | "approve" | "cancel" | "reverse",
  ) {
    setEditor(null);
    setReview({ record, action });
    setCosts({});
    setError("");
  }
  function exportCsv() {
    if (!data) return;
    const rows = [
      [
        "Reference",
        "Date",
        "State",
        "Lot",
        "Book quantity",
        "Physical quantity",
        "Approved adjustment",
        "Reason / notes",
      ],
      ...data.counts.flatMap((c) =>
        c.lines.map((l) => [
          c.reference,
          c.date,
          c.state,
          l.code,
          l.expected_remaining,
          l.counted,
          l.adjustment ?? "",
          c.notes + " · " + (c.review_note ?? ""),
        ]),
      ),
    ];
    const url = URL.createObjectURL(
      new Blob(
        ["\uFEFF" + rows.map((r) => r.map(csvText).join(",")).join("\r\n")],
        { type: "text/csv;charset=utf-8" },
      ),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "caneflow-stock-counts.csv";
    a.click();
    URL.revokeObjectURL(url);
  }
  const stale = editor?.rows.some((r) => {
    const lot = data?.lots.find((l) => l.id === r.lot_id);
    return (
      lot &&
      lot.remaining !== r.expected_remaining &&
      units(lot.remaining) !== units(r.expected_remaining)
    );
  });
  return (
    <div className="operations">
      <div className="sales-title">
        <div>
          <p className="eyebrow">SOCANE · CONTROLLED INVENTORY</p>
          <h1>Stock counts & adjustments</h1>
          <p>
            {company.name} · {company.role}
          </p>
        </div>
        <div className="sales-actions">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void reload()}
          >
            Reload stock counts
          </Button>
          <Button disabled={busy || !data} onClick={() => start()}>
            New physical count
          </Button>
          <Button
            variant="outline"
            disabled={busy || !data}
            onClick={exportCsv}
          >
            Export count CSV
          </Button>
        </div>
      </div>
      <div className="accounting-notice">
        <p>
          Record the physical count of specific existing lots. Drafts and
          submissions change no stock. A different administrator or accountant
          must review any adjustment and explicitly price found stock.
          Production posting stays locked. Changed book quantities or costs
          require a fresh count.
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
          {error ? "Reload stock counts to retry." : "Loading stock counts…"}
        </p>
      ) : (
        <>
          {finance && (
            <section className="panel sales-panel">
              <h2>Count variance mapping</h2>
              <p>
                {data.settings
                  ? "Configured expense account: " +
                    (data.accounts.find(
                      (a) => a.id === data.settings?.variance_account,
                    )?.name ?? data.settings.variance_account)
                  : "An administrator must select the reviewed expense account for count shortages and gains."}{" "}
                Mappings freeze after the first posted adjustment.
              </p>
              {admin && (
                <form
                  className="planning-editor"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act({
                      action: "settings",
                      id: company.id,
                      variance_account: new FormData(e.currentTarget).get(
                        "variance_account",
                      ),
                    });
                  }}
                >
                  <fieldset
                    disabled={
                      busy || data.counts.some((c) => c.event_id !== null)
                    }
                  >
                    <div className="ops-form-grid">
                      <label>
                        Variance expense account
                        <select
                          name="variance_account"
                          required
                          defaultValue={data.settings?.variance_account ?? ""}
                        >
                          <option value="">
                            Choose approved expense account
                          </option>
                          {data.accounts
                            .filter((a) => a.kind === "Expense")
                            .map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.code} · {a.name}
                              </option>
                            ))}
                        </select>
                      </label>
                    </div>
                    <Button type="submit">Save count mapping</Button>
                  </fieldset>
                </form>
              )}
            </section>
          )}
          {editor && (
            <section className="panel sales-panel">
              <h2>
                {editor.version ? "Edit draft count" : "New physical count"}
              </h2>
              <form className="planning-editor" onSubmit={save}>
                <fieldset disabled={busy}>
                  <div className="ops-form-grid">
                    <label>
                      Count reference
                      <input
                        required
                        maxLength={80}
                        value={editor.reference}
                        onChange={(e) =>
                          setEditor({ ...editor, reference: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      Count date
                      <input
                        type="date"
                        required
                        max={today()}
                        value={editor.date}
                        onChange={(e) =>
                          setEditor({ ...editor, date: e.target.value })
                        }
                      />
                    </label>
                  </div>
                  <p>
                    Use the item’s base unit. Piece counts must be whole;
                    kg/litre counts support four decimals. Reselect any changed
                    lot and enter a fresh physical count. Save a separate record
                    after 40 lots.
                  </p>
                  {editor.rows.map((r, index) => {
                    const lot = data.lots.find((l) => l.id === r.lot_id),
                      item = data.items.find((i) => i.id === lot?.item_id);
                    return (
                      <div className="ops-input-row" key={index}>
                        <label>
                          Lot {index + 1}
                          <select
                            required
                            value={r.lot_id}
                            onChange={(e) => {
                              const lot = data.lots.find(
                                (l) => l.id === e.target.value,
                              );
                              setEditor({
                                ...editor,
                                rows: editor.rows.map((x, i) =>
                                  i === index
                                    ? {
                                        lot_id: e.target.value,
                                        expected_remaining:
                                          lot?.remaining ?? "",
                                        counted: "",
                                      }
                                    : x,
                                ),
                              });
                            }}
                          >
                            <option value="">Choose counted company lot</option>
                            {data.lots.map((l) => (
                              <option key={l.id} value={l.id}>
                                {l.code} ·{" "}
                                {locationName(data.locations, l.location_id)} ·{" "}
                                {
                                  data.items.find((i) => i.id === l.item_id)
                                    ?.name
                                }{" "}
                                · {l.remaining}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Book quantity ({item?.unit ?? "base unit"})
                          <input readOnly value={r.expected_remaining} />
                        </label>
                        <label>
                          Physical quantity for lot {index + 1}
                          <input
                            required
                            inputMode="decimal"
                            value={r.counted}
                            onChange={(e) =>
                              setEditor({
                                ...editor,
                                rows: editor.rows.map((x, i) =>
                                  i === index
                                    ? { ...x, counted: e.target.value }
                                    : x,
                                ),
                              })
                            }
                          />
                        </label>
                        <div className="ops-line-actions">
                          <Button
                            type="button"
                            variant="ghost"
                            disabled={editor.rows.length === 1}
                            onClick={() =>
                              setEditor({
                                ...editor,
                                rows: editor.rows.filter((_, i) => i !== index),
                              })
                            }
                          >
                            Remove count line {index + 1}
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                  <Button
                    type="button"
                    variant="outline"
                    disabled={editor.rows.length >= 40}
                    onClick={() =>
                      setEditor({
                        ...editor,
                        rows: [
                          ...editor.rows,
                          { lot_id: "", expected_remaining: "", counted: "" },
                        ],
                      })
                    }
                  >
                    Add counted lot
                  </Button>
                  <label>
                    Physical count notes
                    <textarea
                      required
                      minLength={3}
                      maxLength={500}
                      value={editor.notes}
                      onChange={(e) =>
                        setEditor({ ...editor, notes: e.target.value })
                      }
                    />
                  </label>
                  {stale && (
                    <p role="alert">
                      Book quantities changed. Reselect the affected lot and
                      recount before saving.
                    </p>
                  )}
                  <label className="sales-check">
                    <input type="checkbox" required /> I counted these physical
                    lots and reviewed the shown book quantities and base units.
                  </label>
                  <div className="sales-actions">
                    <Button type="submit" disabled={!!stale}>
                      Save count draft
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setEditor(null)}
                    >
                      Cancel count editor
                    </Button>
                  </div>
                </fieldset>
              </form>
            </section>
          )}
          {review && (
            <section className="panel sales-panel">
              <h2>
                {review.action === "approve"
                  ? "Independent count review"
                  : review.action === "submit"
                    ? "Submit physical count"
                    : review.action === "reverse"
                      ? "Correct stock adjustment"
                      : "Withdraw unposted count"}
                : {review.record.reference}
              </h2>
              <form className="planning-editor" onSubmit={perform}>
                <fieldset disabled={busy}>
                  <p>{review.record.notes}</p>
                  <ul>
                    {review.record.lines.map((l) => (
                      <li key={l.lot_id}>
                        {l.code} ({locationName(data.locations, l.location_id)}
                        ): book {l.expected_remaining} → physical {l.counted}
                        {finance && l.expected_value !== undefined
                          ? " · book value " + money(l.expected_value)
                          : ""}
                      </li>
                    ))}
                  </ul>
                  {review.action === "approve" && (
                    <>
                      <p>
                        Verify physical evidence, the original lot/expiry,
                        shortages and the approved valuation of found stock. The
                        server rechecks quantities, costs, dates and the open
                        period under a company lock. Found stock receives a new
                        linked lot. No-variance reviews create no journal.
                      </p>
                      <div className="ops-form-grid">
                        {review.record.lines
                          .filter(
                            (l) =>
                              units(l.counted) > units(l.expected_remaining),
                          )
                          .map((l) => (
                            <label key={l.lot_id}>
                              Reviewed unit cost for {l.code}
                              <input
                                required
                                inputMode="decimal"
                                value={costs[l.lot_id] ?? ""}
                                onChange={(e) =>
                                  setCosts({
                                    ...costs,
                                    [l.lot_id]: e.target.value,
                                  })
                                }
                              />
                            </label>
                          ))}
                      </div>
                    </>
                  )}
                  {review.action === "submit" && (
                    <p>
                      Submission freezes this report. If stock or cost changes
                      before approval, withdraw it and perform a fresh count. A
                      different finance reviewer must approve it.
                    </p>
                  )}
                  {review.action === "reverse" && (
                    <>
                      <p>
                        This preserves the original count and posts its linked
                        correction. Used found-stock lots block correction until
                        downstream movements are reversed. Confirm the physical
                        correction before recording it.
                      </p>
                      <div className="ops-form-grid">
                        <label>
                          Correction date
                          <input
                            name="date"
                            type="date"
                            required
                            min={review.record.date}
                            max={today()}
                            defaultValue={today()}
                          />
                        </label>
                      </div>
                    </>
                  )}
                  {review.action !== "submit" && (
                    <label>
                      Count review reason
                      <textarea
                        name="reason"
                        required
                        minLength={3}
                        maxLength={400}
                      />
                    </label>
                  )}
                  <label className="sales-check">
                    <input type="checkbox" required />{" "}
                    {review.action === "approve"
                      ? "I independently reviewed this count and the gain costs; I am not its reporting worker."
                      : "I reviewed the count evidence and this action."}
                  </label>
                  <div className="sales-actions">
                    <Button type="submit">
                      {review.action === "approve"
                        ? "Approve reviewed adjustment"
                        : review.action === "submit"
                          ? "Confirm count submission"
                          : review.action === "reverse"
                            ? "Record count correction"
                            : "Confirm count withdrawal"}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setReview(null)}
                    >
                      Cancel count review
                    </Button>
                  </div>
                </fieldset>
              </form>
            </section>
          )}
          <section className="panel sales-panel">
            <h2>Physical count history</h2>
            {data.counts.length === 0 ? (
              <p>No physical counts recorded.</p>
            ) : (
              data.counts.map((c) => {
                const own = c.reported_by === data.actor_id;
                return (
                  <article className="accounting-notice" key={c.id}>
                    <div>
                      <h3>
                        {c.reference} · {c.state}
                      </h3>
                      <p>
                        {c.date} · version {c.version} · reporting worker{" "}
                        {c.reported_by}
                      </p>
                      <p>{c.notes}</p>
                      {c.review_note && <p>Review: {c.review_note}</p>}
                      {c.correction_note && (
                        <p>Correction: {c.correction_note}</p>
                      )}
                      <details>
                        <summary>Count lines for {c.reference}</summary>
                        <ul>
                          {c.lines.map((l) => (
                            <li key={l.lot_id}>
                              {l.code} (
                              {locationName(data.locations, l.location_id)}):
                              book {l.expected_remaining}, physical {l.counted}
                              {l.adjustment !== undefined
                                ? ", adjustment " + l.adjustment
                                : ""}
                              {finance && l.cost !== undefined
                                ? " · adjustment value " + money(l.cost)
                                : ""}
                            </li>
                          ))}
                        </ul>
                        {c.reviewed_by && <p>Reviewer {c.reviewed_by}</p>}
                        {c.corrected_by && (
                          <p>Correction reviewer {c.corrected_by}</p>
                        )}
                        {c.event_id && <p>Linked adjustment {c.event_id}</p>}
                      </details>
                      <div className="sales-actions">
                        {own && c.state === "draft" && (
                          <>
                            <Button
                              variant="outline"
                              disabled={busy}
                              onClick={() => start(c)}
                            >
                              Edit {c.reference}
                            </Button>
                            <Button
                              disabled={busy}
                              onClick={() => openReview(c, "submit")}
                            >
                              Submit {c.reference}
                            </Button>
                          </>
                        )}
                        {finance &&
                          c.state === "submitted" &&
                          !own &&
                          c.submitted_by !== data.actor_id && (
                            <Button
                              disabled={busy}
                              onClick={() => openReview(c, "approve")}
                            >
                              Review {c.reference}
                            </Button>
                          )}
                        {finance && c.state === "submitted" && own && (
                          <p>
                            Another administrator or accountant must review your
                            count.
                          </p>
                        )}
                        {(own || finance) &&
                          ["draft", "submitted"].includes(c.state) && (
                            <Button
                              variant="outline"
                              disabled={busy}
                              onClick={() => openReview(c, "cancel")}
                            >
                              Withdraw {c.reference}
                            </Button>
                          )}
                        {finance &&
                          !own &&
                          c.submitted_by !== data.actor_id &&
                          c.state === "posted" &&
                          c.event_id && (
                            <Button
                              variant="outline"
                              disabled={busy}
                              onClick={() => openReview(c, "reverse")}
                            >
                              Correct {c.reference}
                            </Button>
                          )}
                      </div>
                    </div>
                  </article>
                );
              })
            )}
          </section>
        </>
      )}
    </div>
  );
}
