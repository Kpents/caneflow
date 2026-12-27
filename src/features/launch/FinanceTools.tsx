import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "../../components/ui/button";
import { decimal, exactMoney } from "../accounting/ledger";
import {
  emptyProfile,
  signedUnits,
  type LaunchConnection,
  type LaunchState,
  type Reconciliation,
  type Profile,
} from "./api";
import type { OperationsConnection } from "../operations/api";
import type { BusinessState } from "../operations/model";
import { csvText } from "../../lib/csv";
import "../operations/operations.css";
const today = () => new Date().toISOString().slice(0, 10);
export default function FinanceTools({
  connection,
  operations,
  admin,
  view,
}: {
  connection: LaunchConnection;
  operations: OperationsConnection;
  admin: boolean;
  view: "reconciliation" | "company";
}) {
  const [state, setState] = useState<LaunchState | null>(null),
    [business, setBusiness] = useState<BusinessState | null>(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [draft, setDraft] = useState<Reconciliation | null>(null),
    [profile, setProfile] = useState<Profile>(emptyProfile);
  const keys = useRef(new Map<string, string>());
  async function load() {
    const [s, b] = await Promise.all([
      connection.read(),
      operations.business(),
    ]);
    setState(s);
    setBusiness(b);
    setProfile(s.profile ?? emptyProfile);
  }
  useEffect(() => {
    let active = true;
    Promise.all([connection.read(), operations.business()])
      .then(([s, b]) => {
        if (active) {
          setState(s);
          setBusiness(b);
          setProfile(s.profile ?? emptyProfile);
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [connection, operations]);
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
      setDraft(null);
      await load();
      keys.current.delete(serialized);
      setNotice("Saved. The database recorded the change and audit event.");
    } catch (e) {
      if (committed) {
        setState(null);
        setBusiness(null);
      }
      setError(
        (committed
          ? "Saved, but refresh failed. Reload before continuing. "
          : "") + (e instanceof Error ? e.message : "Unable to save"),
      );
    } finally {
      setBusy(false);
    }
  }
  function newStatement() {
    setDraft({
      id: crypto.randomUUID(),
      account_id: "",
      reference: "",
      starts_on: today().slice(0, 8) + "01",
      ends_on: today(),
      opening: "0",
      closing: "0",
      rows: [],
      version: 0,
      state: "draft",
      book_closing: null,
      book_changed: false,
    });
    setError("");
    setNotice("");
  }
  const used = new Set(
    state?.reconciliations
      .filter((r) => r.state === "finalized")
      .flatMap((r) => r.rows.map((x) => x.line_id)),
  );
  const candidates =
    state?.lines.filter(
      (l) =>
        draft &&
        l.account_id === draft.account_id &&
        l.date <= draft.ends_on &&
        !used.has(l.id),
    ) ?? [];
  function exportStatement(r: Reconciliation) {
    const matched = new Set(r.rows.map((x) => x.line_id));
    const rows = [
      ["Statement", r.reference],
      ["Dates", r.starts_on, r.ends_on],
      ["Opening", r.opening],
      ["Closing", r.closing],
      ["Book closing", r.book_closing ?? "Draft"],
      ["State", r.state],
      ["Backdated book changes", String(r.book_changed)],
      [],
      ["Date", "Description", "Signed GHS", "Ledger line"],
      ...r.rows.map((x) => [x.date, x.description, x.amount, x.line_id]),
      [],
      ["Outstanding book entries"],
      ...state!.lines
        .filter(
          (l) =>
            l.account_id === r.account_id &&
            l.date <= r.ends_on &&
            !matched.has(l.id) &&
            !state!.reconciliations.some(
              (prior) =>
                prior.state === "finalized" &&
                prior.ends_on < r.ends_on &&
                prior.rows.some((x) => x.line_id === l.id),
            ),
        )
        .map((l) => [l.date, l.reference, l.amount, l.id]),
    ];
    const url = URL.createObjectURL(
      new Blob(
        ["\uFEFF" + rows.map((row) => row.map(csvText).join(",")).join("\r\n")],
        { type: "text/csv;charset=utf-8" },
      ),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "caneflow-reconciliation.csv";
    a.click();
    URL.revokeObjectURL(url);
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (draft) void save({ action: "reconciliation_save", ...draft });
    else if (view === "company") void save({ action: "profile", ...profile });
  }
  return (
    <div className="operations">
      <div className="sales-title">
        <div>
          <p className="eyebrow">SOCANE · FINANCIAL CONTROLS</p>
          <h1>
            {view === "company" ? "Company details" : "Bank reconciliation"}
          </h1>
          <p>
            {view === "company"
              ? "Enter confirmed business information."
              : "Match bank or mobile money statements to posted ledger entries."}
          </p>
        </div>
        <div className="sales-actions">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              load()
                .then(() => {
                  setError("");
                  setDraft(null);
                })
                .catch((e) => setError(e.message))
                .finally(() => setBusy(false));
            }}
          >
            Refresh finance tools
          </Button>
          {view === "reconciliation" && (
            <Button disabled={busy || !state} onClick={newStatement}>
              New statement
            </Button>
          )}
        </div>
      </div>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!state || !business ? (
        <p role="status">
          {error ? "Refresh to retry." : "Loading finance tools…"}
        </p>
      ) : view === "company" ? (
        <section className="panel sales-panel">
          <h2>Business identity</h2>
          <p>
            Saving these details does not approve tax treatment, opening
            balances or live invoicing. Production posting remains locked.
          </p>
          <form onSubmit={submit} className="ops-form">
            <fieldset disabled={!admin || busy}>
              <div className="ops-form-grid">
                {(
                  [
                    "legal_name",
                    "registration_number",
                    "address",
                    "phone",
                    "email",
                  ] as const
                ).map((k) => (
                  <label key={k}>
                    {
                      {
                        legal_name: "Legal company name",
                        registration_number: "Business registration number",
                        address: "Business address",
                        phone: "Company phone",
                        email: "Company email",
                      }[k]
                    }
                    <input
                      type={k === "email" ? "email" : "text"}
                      maxLength={
                        k === "address"
                          ? 1000
                          : k === "registration_number"
                            ? 100
                            : k === "phone"
                              ? 80
                              : 200
                      }
                      value={profile[k]}
                      onChange={(e) =>
                        setProfile({ ...profile, [k]: e.target.value })
                      }
                    />
                  </label>
                ))}
                <label>
                  Tax registration status
                  <select
                    value={profile.tax_status}
                    onChange={(e) =>
                      setProfile({ ...profile, tax_status: e.target.value })
                    }
                  >
                    <option value="unconfirmed">Not confirmed</option>
                    <option value="registered">
                      Registered — requires accountant review
                    </option>
                    <option value="not_registered">
                      Not registered — requires accountant review
                    </option>
                  </select>
                </label>
              </div>
              <Button type="submit" disabled={busy}>
                Save company details
              </Button>
            </fieldset>
          </form>
          {!admin && <p>Only an administrator can update company details.</p>}
        </section>
      ) : (
        <>
          <div className="accounting-notice">
            <p>
              Use signed amounts: money received is positive; money paid is
              negative. Statement fees need a separate approved journal before
              matching. Finalized statements are permanent. Outstanding book
              entries carry into the next statement. The first opening must
              equal the book balance before its start date.
            </p>
          </div>
          {draft && (
            <section className="panel sales-panel">
              <h2>{draft.version ? "Edit statement" : "New statement"}</h2>
              <form onSubmit={submit}>
                <fieldset disabled={busy}>
                  <div className="ops-form-grid">
                    <label>
                      Statement reference
                      <input
                        required
                        maxLength={80}
                        value={draft.reference}
                        onChange={(e) =>
                          setDraft({ ...draft, reference: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      Bank / mobile money account
                      <select
                        required
                        value={draft.account_id}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            account_id: e.target.value,
                            rows: [],
                          })
                        }
                      >
                        <option value="">Choose an asset account</option>
                        {business.ledger.accounts
                          .filter((a) => a.active && a.type === "Asset")
                          .map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.code} · {a.name}
                            </option>
                          ))}
                      </select>
                    </label>
                    {(["starts_on", "ends_on"] as const).map((k) => (
                      <label key={k}>
                        {k === "starts_on"
                          ? "Statement start"
                          : "Statement end"}
                        <input
                          type="date"
                          required
                          max={today()}
                          value={draft[k]}
                          onChange={(e) =>
                            setDraft({ ...draft, [k]: e.target.value })
                          }
                        />
                      </label>
                    ))}
                    {(["opening", "closing"] as const).map((k) => (
                      <label key={k}>
                        {k === "opening"
                          ? "Opening balance GHS"
                          : "Closing balance GHS"}
                        <input
                          required
                          inputMode="decimal"
                          pattern="-?(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?"
                          value={draft[k]}
                          onChange={(e) =>
                            setDraft({ ...draft, [k]: e.target.value })
                          }
                        />
                      </label>
                    ))}
                  </div>
                  <h3>Statement rows</h3>
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Description</th>
                          <th>Signed GHS</th>
                          <th>Match ledger entry</th>
                          <th>Remove</th>
                        </tr>
                      </thead>
                      <tbody>
                        {draft.rows.map((row, i) => (
                          <tr key={row.id}>
                            <td>
                              <input
                                aria-label={`Row ${i + 1} date`}
                                type="date"
                                required
                                min={draft.starts_on}
                                max={draft.ends_on}
                                value={row.date}
                                onChange={(e) =>
                                  setDraft({
                                    ...draft,
                                    rows: draft.rows.map((x) =>
                                      x.id === row.id
                                        ? { ...x, date: e.target.value }
                                        : x,
                                    ),
                                  })
                                }
                              />
                            </td>
                            <td>
                              <input
                                aria-label={`Row ${i + 1} description`}
                                required
                                maxLength={300}
                                value={row.description}
                                onChange={(e) =>
                                  setDraft({
                                    ...draft,
                                    rows: draft.rows.map((x) =>
                                      x.id === row.id
                                        ? { ...x, description: e.target.value }
                                        : x,
                                    ),
                                  })
                                }
                              />
                            </td>
                            <td>
                              <input
                                aria-label={`Row ${i + 1} amount`}
                                required
                                inputMode="decimal"
                                value={row.amount}
                                onChange={(e) =>
                                  setDraft({
                                    ...draft,
                                    rows: draft.rows.map((x) =>
                                      x.id === row.id
                                        ? { ...x, amount: e.target.value }
                                        : x,
                                    ),
                                  })
                                }
                              />
                            </td>
                            <td>
                              <select
                                aria-label={`Row ${i + 1} ledger match`}
                                value={row.line_id}
                                onChange={(e) =>
                                  setDraft({
                                    ...draft,
                                    rows: draft.rows.map((x) =>
                                      x.id === row.id
                                        ? { ...x, line_id: e.target.value }
                                        : x,
                                    ),
                                  })
                                }
                              >
                                <option value="">Unmatched</option>
                                {candidates
                                  .filter(
                                    (l) =>
                                      !draft.rows.some(
                                        (x) =>
                                          x.id !== row.id && x.line_id === l.id,
                                      ),
                                  )
                                  .map((l) => (
                                    <option key={l.id} value={l.id}>
                                      {l.date} · {l.reference} · {l.amount}
                                    </option>
                                  ))}
                              </select>
                            </td>
                            <td>
                              <Button
                                type="button"
                                variant="ghost"
                                onClick={() =>
                                  setDraft({
                                    ...draft,
                                    rows: draft.rows.filter(
                                      (x) => x.id !== row.id,
                                    ),
                                  })
                                }
                              >
                                Remove row {i + 1}
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="sales-actions">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={draft.rows.length >= 500}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          rows: [
                            ...draft.rows,
                            {
                              id: crypto.randomUUID(),
                              date: draft.ends_on,
                              description: "",
                              amount: "",
                              line_id: "",
                            },
                          ],
                        })
                      }
                    >
                      Add statement row
                    </Button>
                    <Button type="submit">Save draft statement</Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setDraft(null)}
                    >
                      Cancel editing
                    </Button>
                  </div>
                </fieldset>
              </form>
            </section>
          )}
          <section className="panel sales-panel">
            <h2>Statements</h2>
            {!state.reconciliations.length && (
              <p>No bank statements recorded.</p>
            )}
            {state.reconciliations.map((r) => (
              <article className="accounting-notice" key={r.id}>
                <div>
                  <h3>
                    {r.reference} · {r.state}
                  </h3>
                  <p>
                    {
                      business.ledger.accounts.find(
                        (a) => a.id === r.account_id,
                      )?.name
                    }{" "}
                    · {r.starts_on} to {r.ends_on}
                  </p>
                  <p>
                    Opening {exactMoney(signedUnits(r.opening))} · Closing{" "}
                    {exactMoney(signedUnits(r.closing))}
                  </p>
                  <p>
                    {r.rows.filter((x) => x.line_id).length} of {r.rows.length}{" "}
                    statement rows matched
                  </p>
                  {r.state === "finalized" && (
                    <p>
                      Book closing {exactMoney(signedUnits(r.book_closing!))} ·
                      Outstanding book movement{" "}
                      {decimal(
                        signedUnits(r.book_closing!) - signedUnits(r.closing),
                      )}
                    </p>
                  )}
                  {r.book_changed && (
                    <p role="alert" className="form-error">
                      Book entries changed after finalization. Review backdated
                      journals and the next reconciliation.
                    </p>
                  )}
                  <div className="sales-actions">
                    {r.state === "draft" && (
                      <>
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() => setDraft(structuredClone(r))}
                        >
                          Edit {r.reference}
                        </Button>
                        <Button
                          disabled={busy || !!draft}
                          onClick={() =>
                            void save({
                              action: "reconciliation_finalize",
                              id: r.id,
                              version: r.version,
                            })
                          }
                        >
                          Finalize {r.reference}
                        </Button>
                      </>
                    )}
                    <Button
                      variant="outline"
                      onClick={() => exportStatement(r)}
                    >
                      Export {r.reference}
                    </Button>
                  </div>
                </div>
              </article>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
