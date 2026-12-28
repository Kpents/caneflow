import { useState } from "react";
import { Button } from "../../components/ui/button";
import { decimal, exactMoney } from "../accounting/ledger";
import { csvText } from "../../lib/csv";
import type { OperationsState } from "./model";
import { performance, performanceCsv } from "./performance";
export default function Performance({
  data,
  from: externalFrom,
  to: externalTo,
}: {
  data: OperationsState;
  from?: string;
  to?: string;
}) {
  const [from, setFrom] = useState(new Date().toISOString().slice(0, 8) + "01"),
    [to, setTo] = useState(new Date().toISOString().slice(0, 10));
  let result: ReturnType<typeof performance> | null = null,
    error = "";
  try {
    result = performance(data, externalFrom ?? from, externalTo ?? to);
  } catch (e) {
    error = (e as Error).message;
  }
  function download() {
    if (!result) return;
    const rows = [
      [
        "Date",
        "Batch",
        "Recipe",
        "Revision",
        "Output bottles",
        "Input",
        "Unit",
        "Expected",
        "Actual",
        "Variance",
        "Recipe efficiency",
        "Recorded batch cost GHS",
      ],
      ...performanceCsv(result),
    ];
    const url = URL.createObjectURL(
      new Blob(
        ["\uFEFF" + rows.map((r) => r.map(csvText).join(",")).join("\r\n")],
        { type: "text/csv;charset=utf-8" },
      ),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "caneflow-manufacturing-performance.csv";
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <section className="panel sales-panel">
      <div className="sales-title">
        <h2>Manufacturing performance</h2>
        <Button variant="outline" disabled={!result} onClick={download}>
          Export manufacturing CSV
        </Button>
      </div>
      <p>
        Historical recipe revisions versus actual consumption for recorded
        batches. Recipe efficiency = expected input ÷ actual input × 100; it is
        not measured extraction yield. A positive quantity variance means more
        input was consumed. Units are kept separate. Corrections are excluded
        from their reversal date.
      </p>
      {!externalFrom && (
        <div className="ops-form-grid">
          <label>
            Performance from
            <input
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label>
            Performance to
            <input
              type="date"
              value={to}
              min={from}
              max={new Date().toISOString().slice(0, 10)}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <p>
            {result.batches.length} active batches · {decimal(result.output)}{" "}
            bottles · {result.incomplete} batches with incomplete historical
            input facts.
          </p>
          {result.batches.map((b) => (
            <article className="accounting-notice" key={b.id}>
              <div>
                <h3>
                  {b.reference} · {b.date}
                </h3>
                <p>
                  {b.recipe} · revision {b.revision ?? "unavailable"} · output{" "}
                  {decimal(b.output)} bottles
                </p>
                {b.cost !== null && (
                  <p>
                    Recorded batch cost {exactMoney(b.cost)} · per bottle{" "}
                    {b.costPerBottle === null
                      ? "Unavailable"
                      : exactMoney(b.costPerBottle)}{" "}
                    · includes reviewed allocations through report end
                  </p>
                )}
                {!b.complete && (
                  <p>
                    Historical inputs are incomplete; no comparison has been
                    inferred from the current recipe.
                  </p>
                )}
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Input / unit</th>
                        <th>Recipe quantity</th>
                        <th>Actual quantity</th>
                        <th>Variance</th>
                        <th>Recipe efficiency</th>
                      </tr>
                    </thead>
                    <tbody>
                      {b.inputs.map((x) => (
                        <tr key={x.id}>
                          <td>
                            {x.name} · {x.unit}
                          </td>
                          <td>{decimal(x.expected)}</td>
                          <td>
                            {x.actual === null
                              ? "Unavailable"
                              : decimal(x.actual)}
                          </td>
                          <td>
                            {x.variance === null
                              ? "Unavailable"
                              : decimal(x.variance)}
                          </td>
                          <td>{x.index ?? "Unavailable"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p>{b.notes}</p>
              </div>
            </article>
          ))}
          {result.batches.length === 0 && (
            <p>No active production batches in this period.</p>
          )}
        </>
      )}
    </section>
  );
}
