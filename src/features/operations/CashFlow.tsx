import { useRef, useState, type FormEvent } from "react";
import { Button } from "../../components/ui/button";
import { decimal, exactMoney, units } from "../accounting/ledger";
import type { BusinessState } from "./model";
import type { OperationsConnection } from "./api";
import { cashFlow } from "./cash-flow";
const categories = ["operating", "investing", "financing"] as const;
export default function CashFlow({
  data,
  connection,
  from,
  to,
  onReload,
}: {
  data: BusinessState;
  connection: OperationsConnection;
  from: string;
  to: string;
  onReload: () => Promise<void>;
}) {
  const r = cashFlow(data, from, to),
    [editing, setEditing] = useState<string | null>(null),
    [lines, setLines] = useState(
      categories.map((category) => ({ category, inflow: "0", outflow: "0" })),
    ),
    [reason, setReason] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    keys = useRef(new Map<string, string>());
  const row = r.rows.find((j) => j.id === editing);
  function edit(id: string) {
    const j = r.rows.find((j) => j.id === id)!;
    setEditing(id);
    setError("");
    setReason(j.review?.reason ?? "");
    setLines(
      categories.map((category) => ({
        category,
        inflow:
          j.review?.lines.find((l) => l.category === category)?.inflow ?? "0",
        outflow:
          j.review?.lines.find((l) => l.category === category)?.outflow ?? "0",
      })),
    );
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!row || busy) return;
    setBusy(true);
    setError("");
    try {
      const command = {
        journal_id: row.id,
        version: row.review?.version ?? 0,
        reason,
        lines: lines.filter((l) => units(l.inflow) + units(l.outflow) > 0n),
      };
      const serialized = JSON.stringify(command);
      if (!keys.current.has(serialized))
        keys.current.set(serialized, crypto.randomUUID());
      await connection.reviewCashFlow(keys.current.get(serialized)!, command);
      setEditing(null);
      await onReload();
      keys.current.delete(serialized);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel sales-panel">
      <h2>Classified cash-flow report</h2>
      <p>
        Development management report · {from} to {to}. Reviewed direct cash
        receipts and payments from the mapped cash, bank and mobile money
        accounts. Reversals inherit the original review with receipts/payments
        swapped. Classifications reflect the latest reviewed policy, including
        corrections to prior periods.
      </p>
      <p>
        Complete all pending reviews and confirm the cash-account scope with
        your accountant before relying on this report. Other cash-equivalent
        accounts, foreign-currency effects and statutory disclosures are not
        inferred. Internal transfers are excluded; mixed external movements need
        gross splits. Interest, dividends and tax treatment require your
        accountant’s policy.
      </p>
      {!r.configured ? (
        <p role="alert">
          Configure sales cash-account mappings before reporting.
        </p>
      ) : (
        <>
          <p role="status">
            {r.missing === 0
              ? "All cash journals reviewed or identified as internal transfers."
              : `${r.missing} cash journals need review. Report incomplete, including zero-net entries.`}
          </p>
          <dl className="ops-statement">
            <div>
              <dt>Opening cash</dt>
              <dd>{exactMoney(r.opening)}</dd>
            </div>
            {categories.map((c) => (
              <div key={c}>
                <dt>{c} activities</dt>
                <dd>
                  Receipts {exactMoney(r.sums[c].inflow)} · Payments{" "}
                  {exactMoney(r.sums[c].outflow)} · Net{" "}
                  {exactMoney(r.sums[c].inflow - r.sums[c].outflow)}
                </dd>
              </div>
            ))}
            <div>
              <dt>Unclassified net movement</dt>
              <dd>{exactMoney(r.unclassified)}</dd>
            </div>
            <div>
              <dt>Closing cash</dt>
              <dd>{exactMoney(r.closing)}</dd>
            </div>
            <div>
              <dt>Reconciliation difference</dt>
              <dd>{exactMoney(r.difference)}</dd>
            </div>
          </dl>
          {error && <p role="alert">{error}</p>}
          {row && (
            <form className="planning-editor" onSubmit={submit}>
              <fieldset disabled={busy}>
                <h3>Review cash flow: {row.reference}</h3>
                <p>
                  Cash debits {exactMoney(row.inflow)} · Cash credits{" "}
                  {exactMoney(row.outflow)} · Net {exactMoney(row.net)}. Any
                  excluded equal receipt/payment amounts must represent internal
                  transfers.
                </p>
                {lines.map((l, n) => (
                  <div className="ops-form-grid" key={l.category}>
                    <label>
                      {l.category} receipts GHS
                      <input
                        required
                        inputMode="decimal"
                        value={l.inflow}
                        onChange={(e) =>
                          setLines(
                            lines.map((x, i) =>
                              i === n ? { ...x, inflow: e.target.value } : x,
                            ),
                          )
                        }
                      />
                    </label>
                    <label>
                      {l.category} payments GHS
                      <input
                        required
                        inputMode="decimal"
                        value={l.outflow}
                        onChange={(e) =>
                          setLines(
                            lines.map((x, i) =>
                              i === n ? { ...x, outflow: e.target.value } : x,
                            ),
                          )
                        }
                      />
                    </label>
                  </div>
                ))}
                <label>
                  Classification reason
                  <textarea
                    required
                    minLength={3}
                    maxLength={500}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </label>
                <div className="sales-actions">
                  <Button type="submit">Save cash-flow review</Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setEditing(null)}
                  >
                    Close cash-flow review
                  </Button>
                </div>
              </fieldset>
            </form>
          )}
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Date / reference</th>
                  <th>Net GHS</th>
                  <th>Review status</th>
                  <th>Classification</th>
                </tr>
              </thead>
              <tbody>
                {r.rows.map((j) => (
                  <tr key={j.id}>
                    <td>
                      {j.date} · {j.reference}
                    </td>
                    <td>{decimal(j.net)}</td>
                    <td>
                      {j.transfer
                        ? "Internal transfer"
                        : j.problem || "Reviewed"}
                      {j.reversalOf ? " · inherited reversal" : ""}
                    </td>
                    <td>
                      {j.review?.reason}
                      <br />
                      {!j.reversalOf && !j.transfer && (
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() => edit(j.id)}
                        >
                          Review {j.reference}
                        </Button>
                      )}
                      {j.reversalOf && j.problem && (
                        <span>
                          Review original journal {j.original} in its report
                          period.
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
