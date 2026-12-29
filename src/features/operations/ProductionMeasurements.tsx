import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Button } from "../../components/ui/button";
import { csvText } from "../../lib/csv";
import { units, decimal } from "../accounting/ledger";
import { latestMeasurement, measuredRuns, ratio } from "./measurements";
import {
  connectMeasurements,
  type MeasurementState,
  type Measurement,
} from "./measurement-api";
import type { SupabaseClient } from "@supabase/supabase-js";
import "./operations.css";
const today = () => new Date().toISOString().slice(0, 10),
  utcInput = (value: string) => new Date(value).toISOString().slice(0, 19),
  utcValue = (value: string) =>
    new Date(value + "Z").toISOString().replace(".000Z", "Z");
export default function ProductionMeasurements({
  client,
  companyId,
}: {
  client: SupabaseClient;
  companyId: string;
}) {
  const connection = useMemo(
    () => connectMeasurements(client, companyId),
    [client, companyId],
  );
  const [data, setData] = useState<MeasurementState | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [from, setFrom] = useState(today().slice(0, 8) + "01"),
    [to, setTo] = useState(today()),
    [batchId, setBatchId] = useState(""),
    [editorId, setEditorId] = useState(crypto.randomUUID()),
    [selected, setSelected] = useState<string[]>([]),
    [withdraw, setWithdraw] = useState<Measurement | null>(null);
  const keys = useRef(new Map<string, string>());
  useEffect(() => {
    let active = true;
    connection
      .read()
      .then((s) => {
        if (active) setData(s);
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
      setBatchId("");
      setWithdraw(null);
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
    const serialized = JSON.stringify(command);
    if (!keys.current.has(serialized))
      keys.current.set(serialized, crypto.randomUUID());
    let committed = false;
    try {
      await connection.command(keys.current.get(serialized)!, command);
      committed = true;
      setBatchId("");
      setWithdraw(null);
      setData(await connection.read());
      keys.current.delete(serialized);
      setNotice(
        "Measurement history saved. Stock, costs and journals are unchanged.",
      );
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
  function open(batch: string) {
    setBatchId(batch);
    setEditorId(crypto.randomUUID());
    setWithdraw(null);
    setSelected(
      data
        ? (latestMeasurement(data, batch)?.cane_inputs.map((i) => i.item_id) ??
            [])
        : [],
    );
  }
  const batch = data?.batches.find((b) => b.id === batchId),
    last = data && batch ? latestMeasurement(data, batch.id) : null,
    cane =
      batch?.inputs.filter((i) => i.kind === "raw" && i.unit === "kg") ?? [],
    kg = cane
      .filter((i) => selected.includes(i.item_id))
      .reduce((n, i) => n + units(i.quantity), 0n);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!batch || selected.length === 0) return;
    const f = Object.fromEntries(new FormData(e.currentTarget));
    try {
      await act({
        action: "record",
        id: editorId,
        batch_id: batch.id,
        version: last?.version ?? 0,
        cane_item_ids: selected,
        extracted_litres: f.extracted_litres,
        started_at: utcValue(String(f.started_at)),
        ended_at: utcValue(String(f.ended_at)),
        reason: f.reason,
        confirmed: true,
      });
    } catch (e) {
      setError((e as Error).message);
    }
  }
  let report: ReturnType<typeof measuredRuns> | null = null,
    reportError = "";
  try {
    if (data) report = measuredRuns(data, from, to);
  } catch (e) {
    reportError = (e as Error).message;
  }
  function download() {
    if (!report) return;
    const rows = [
      [
        "Batch date",
        "Batch",
        "Revision",
        "Selected cane kg",
        "Measured juice litres",
        "Start UTC",
        "End UTC",
        "Elapsed seconds",
        "Litres per kg",
        "Litres per elapsed hour",
      ],
      ...report.rows.map(({ batch: b, measurement: m }) => [
        b.date,
        b.reference,
        String(m!.version),
        m!.cane_kg,
        m!.extracted_litres,
        m!.started_at,
        m!.ended_at,
        String(m!.duration_seconds),
        ratio(units(m!.extracted_litres), units(m!.cane_kg)),
        decimal(
          (units(m!.extracted_litres) * 3600n +
            BigInt(m!.duration_seconds) / 2n) /
            BigInt(m!.duration_seconds),
        ),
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
    a.download = "caneflow-measured-production.csv";
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="operations-page">
      <div className="section-heading">
        <div>
          <h1>Measured yield & production time</h1>
          <p>
            Actual measured juice and elapsed run time for recorded batches. No
            density, yield percentage, labour cost or bottle volume is inferred.
          </p>
        </div>
        <Button variant="outline" disabled={busy} onClick={() => void reload()}>
          Reload measurements
        </Button>
      </div>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!data ? (
        <p role="status">
          {error
            ? "Reload measurements to continue."
            : "Loading batch measurements…"}
        </p>
      ) : (
        <>
          <section className="panel sales-panel">
            <h2>Record a measured run</h2>
            <p>
              Select all actual kg inputs that were cane for this run. Other
              ingredients must stay unselected. The server derives cane weight
              from immutable actual batch consumption; staff enter measured
              extracted juice before dilution or blending. One measurement
              covers the whole recorded batch, not a shared pressing run split
              across batches.
            </p>
            <label>
              Production batch
              <select
                value={batchId}
                onChange={(e) => open(e.target.value)}
                disabled={busy}
              >
                <option value="">Choose an unreversed production batch</option>
                {data.batches
                  .filter((b) => !b.reversed)
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.reference} · {b.date}
                    </option>
                  ))}
              </select>
            </label>
            {batch && (
              <form key={editorId} className="planning-editor" onSubmit={save}>
                <h3>
                  {last
                    ? "Record measurement revision"
                    : "New batch measurement"}{" "}
                  · {batch.reference}
                </h3>
                <fieldset disabled={busy}>
                  <p>Recorded cane candidates:</p>
                  {cane.length === 0 ? (
                    <p>
                      No actual raw kg input is available for this batch. Do not
                      substitute a recipe estimate or convert litres into kg.
                    </p>
                  ) : (
                    cane.map((i) => (
                      <label className="sales-check" key={i.item_id}>
                        <input
                          type="checkbox"
                          checked={selected.includes(i.item_id)}
                          onChange={(e) =>
                            setSelected(
                              e.target.checked
                                ? [...selected, i.item_id]
                                : selected.filter((id) => id !== i.item_id),
                            )
                          }
                        />
                        {i.name} · {i.quantity} kg actually consumed
                      </label>
                    ))
                  )}
                  <p>
                    Selected cane weight: <b>{decimal(kg)} kg</b>
                  </p>
                  <label>
                    Measured extracted juice (litres)
                    <input
                      name="extracted_litres"
                      inputMode="decimal"
                      pattern="[0-9]+(\.[0-9]{1,4})?"
                      defaultValue={last?.extracted_litres ?? ""}
                      required
                    />
                  </label>
                  <div className="ops-form-grid">
                    <label>
                      Run start (UTC / Ghana)
                      <input
                        name="started_at"
                        type="datetime-local"
                        step="1"
                        defaultValue={last ? utcInput(last.started_at) : ""}
                        required
                      />
                    </label>
                    <label>
                      Run end (UTC / Ghana)
                      <input
                        name="ended_at"
                        type="datetime-local"
                        step="1"
                        defaultValue={last ? utcInput(last.ended_at) : ""}
                        required
                      />
                    </label>
                  </div>
                  <p>
                    Start on the batch date. Finish after the start, within 24
                    hours and no later than now. Times are UTC/Ghana; this is
                    elapsed run time, not employee hours.
                  </p>
                  <label>
                    Measurement or correction reason
                    <textarea
                      name="reason"
                      minLength={3}
                      maxLength={400}
                      required
                    />
                  </label>
                  <label className="sales-check">
                    <input type="checkbox" required />I verified all selected
                    cane, the measured undiluted juice, whole-batch coverage and
                    actual UTC run times.
                  </label>
                  <Button type="submit" disabled={selected.length === 0}>
                    Save measured run
                  </Button>{" "}
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setBatchId("")}
                  >
                    Close measurement
                  </Button>
                </fieldset>
              </form>
            )}
          </section>
          <section className="panel sales-panel">
            <div className="sales-title">
              <h2>Measured run report</h2>
              <Button variant="outline" disabled={!report} onClick={download}>
                Export measured runs CSV
              </Button>
            </div>
            <div className="ops-form-grid">
              <label>
                Batch dates from
                <input
                  type="date"
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                />
              </label>
              <label>
                Batch dates to
                <input
                  type="date"
                  value={to}
                  max={today()}
                  onChange={(e) => setTo(e.target.value)}
                />
              </label>
            </div>
            <p>
              Latest measurement revisions for these batch dates; not a record
              of what was known on the report end date. Batches corrected by
              report end and withdrawn measurements are excluded. Totals cover
              measured batches only. Summed run durations can overlap and do not
              represent factory shift hours.
            </p>
            {reportError && <p role="alert">{reportError}</p>}
            {report && (
              <>
                <p>
                  {report.rows.length} measured batches · {report.missing}{" "}
                  without a current measurement · {report.batches} eligible
                  batches
                </p>
                <div className="ops-metrics">
                  <div className="panel">
                    <span>Measured juice</span>
                    <b>{decimal(report.litres)} L</b>
                  </div>
                  <div className="panel">
                    <span>Selected cane</span>
                    <b>{decimal(report.kg)} kg</b>
                  </div>
                  <div className="panel">
                    <span>Weighted extraction</span>
                    <b>{report.yieldPerKg} L/kg</b>
                  </div>
                  <div className="panel">
                    <span>Measured throughput</span>
                    <b>{report.litresPerHour} L/hour</b>
                  </div>
                </div>
                <p>
                  Summed elapsed minutes: {ratio(report.seconds, 60n)}. These
                  measures do not change inventory output, recipe efficiency,
                  allocated labour/overhead or product profit.
                </p>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Batch / date</th>
                        <th>Revision</th>
                        <th>Cane kg</th>
                        <th>Juice L</th>
                        <th>Elapsed minutes</th>
                        <th>Recorded by</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.rows.map(({ batch: b, measurement: m }) => (
                        <tr key={b.id}>
                          <td>
                            {b.reference}
                            <br />
                            {b.date}
                          </td>
                          <td>{m!.version}</td>
                          <td>{m!.cane_kg}</td>
                          <td>{m!.extracted_litres}</td>
                          <td>{ratio(BigInt(m!.duration_seconds), 60n)}</td>
                          <td>{m!.recorded_by}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
          <section className="panel sales-panel">
            <h2>Measurement history</h2>
            {data.batches
              .filter((b) => data.measurements.some((m) => m.batch_id === b.id))
              .map((b) => {
                const current = latestMeasurement(data, b.id);
                return (
                  <article className="planning-editor" key={b.id}>
                    <h3>
                      {b.reference} ·{" "}
                      {b.reversed
                        ? "Batch reversed"
                        : current?.state === "withdrawn"
                          ? "Measurement withdrawn"
                          : "Measured"}
                    </h3>
                    {!b.reversed && (
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => open(b.id)}
                      >
                        Revise {b.reference}
                      </Button>
                    )}{" "}
                    {current?.state === "recorded" && (
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          setWithdraw(current);
                          setBatchId("");
                          setEditorId(crypto.randomUUID());
                        }}
                      >
                        Withdraw {b.reference}
                      </Button>
                    )}
                    <details>
                      <summary>Revision history for {b.reference}</summary>
                      {data.measurements
                        .filter((m) => m.batch_id === b.id)
                        .sort((a, b) => b.version - a.version)
                        .map((m) => (
                          <div key={m.id}>
                            <p>
                              Revision {m.version} · {m.state} · {m.recorded_at}{" "}
                              · recorded by {m.recorded_by}
                            </p>
                            <p>
                              {m.cane_kg} kg selected cane ·{" "}
                              {m.extracted_litres} L · {m.started_at} →{" "}
                              {m.ended_at}
                            </p>
                            <p>{m.reason}</p>
                          </div>
                        ))}
                    </details>
                  </article>
                );
              })}
            {data.measurements.length === 0 && (
              <p>No physical measurements recorded.</p>
            )}
          </section>
          {withdraw && (
            <form
              className="panel sales-form"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void act({
                  action: "withdraw",
                  id: editorId,
                  batch_id: withdraw.batch_id,
                  version: withdraw.version,
                  reason: f.get("reason"),
                  confirmed: true,
                });
              }}
            >
              <h2>Withdraw measurement for {withdraw.batch_reference}</h2>
              <p>
                Appends a withdrawal; all original facts remain in history. The
                run leaves current measurement totals.
              </p>
              <fieldset disabled={busy}>
                <label>
                  Withdrawal reason
                  <textarea
                    name="reason"
                    minLength={3}
                    maxLength={400}
                    required
                  />
                </label>
                <label className="sales-check">
                  <input type="checkbox" required />I reviewed this measurement
                  withdrawal.
                </label>
                <Button type="submit">Confirm measurement withdrawal</Button>{" "}
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setWithdraw(null)}
                >
                  Close withdrawal
                </Button>
              </fieldset>
            </form>
          )}
        </>
      )}
    </div>
  );
}
