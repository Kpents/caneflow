import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CompanyAccess } from "../accounting/api";
import { units, exactMoney } from "../accounting/ledger";
import { Button } from "../../components/ui/button";
import LocationPicker, { locationName } from "./LocationPicker";
import { multiplyQuantity } from "./model";
import { connectWip, type WipState, type WipJob } from "./wip-api";
import "./operations.css";
const today = () => new Date().toISOString().slice(0, 10);
type Action =
  | "scrap"
  | "configure"
  | "start"
  | "pool"
  | "allocate"
  | "finish"
  | "reopen"
  | "cancel"
  | "reverse_allocation";
export default function WorkInProgress({
  client,
  company,
}: {
  client: SupabaseClient;
  company: CompanyAccess;
}) {
  const connection = useMemo(
    () => connectWip(client, company.id),
    [client, company.id],
  );
  const [data, setData] = useState<WipState | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [action, setAction] = useState<Action | null>(null),
    [job, setJob] = useState<WipJob | null>(null),
    [rid, setRid] = useState<string>(crypto.randomUUID()),
    [recipeId, setRecipeId] = useState(""),
    [planned, setPlanned] = useState("1"),
    [actual, setActual] = useState<Record<string, string>>({}),
    [allocation, setAllocation] = useState("");
  const keys = useRef(new Map<string, string>()),
    finance = company.role === "administrator" || company.role === "accountant";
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
      setAction(null);
    } catch (e) {
      setData(null);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function open(a: Action, j: WipJob | null = null, allocationId = "") {
    setAction(a);
    setJob(j);
    setRid(j?.id ?? (a === "configure" ? company.id : crypto.randomUUID()));
    setRecipeId("");
    setPlanned("1");
    setActual({});
    setAllocation(allocationId);
    setError("");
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
      setAction(null);
      setData(await connection.read());
      keys.current.delete(serialized);
      setNotice(
        "WIP record saved with linked stock, cost and journal controls.",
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
  function plan(recipe: string, q: string) {
    setRecipeId(recipe);
    setPlanned(q);
    const r = data?.operations.recipes.find((r) => r.id === recipe);
    const inputs: Record<string, string> = {};
    for (const i of r?.inputs ?? []) {
      try {
        inputs[i.item_id] = multiplyQuantity(i.quantity, q);
      } catch {
        inputs[i.item_id] = "";
      }
    }
    setActual(inputs);
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!action || !data) return;
    const f = Object.fromEntries(new FormData(e.currentTarget));
    const command: Record<string, unknown> = {
      ...f,
      action,
      id: rid,
      confirmed: true,
    };
    if (job) command.version = job.version;
    if (action === "configure") command.version = data.settings?.version ?? 0;
    if (action === "start") {
      const r = data.operations.recipes.find((r) => r.id === recipeId);
      command.version = 0;
      command.recipe_id = recipeId;
      command.recipe_version = r?.version;
      command.planned_quantity = planned;
      command.inputs = r?.inputs.map((i) => ({
        item_id: i.item_id,
        quantity: actual[i.item_id] ?? "",
      }));
    }
    if (action === "reverse_allocation") command.allocation_id = allocation;
    void act(command);
  }
  const recipe = data?.operations.recipes.find((r) => r.id === recipeId),
    title: Record<Action, string> = {
      scrap: "Write off failed WIP",
      configure: "Configure dedicated WIP asset",
      start: "Issue actual materials to WIP",
      pool: "Review recorded labour / overhead cost pool",
      allocate: "Allocate reviewed minutes to WIP",
      finish: "Complete WIP into finished stock",
      reopen: "Reopen completed or written-off WIP",
      cancel: "Cancel WIP and restore materials",
      reverse_allocation: "Correct WIP cost allocation",
    };
  return (
    <div className="operations-page">
      <div className="section-heading">
        <div>
          <h1>WIP & labour allocation</h1>
          <p>
            Issue actual materials, allocate recorded expenses by reviewed
            minutes, then complete the whole job into finished inventory.
            Development records only.
          </p>
        </div>
        <Button variant="outline" disabled={busy} onClick={() => void reload()}>
          Reload WIP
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
          {error ? "Reload WIP to continue." : "Loading WIP…"}
        </p>
      ) : (
        <>
          {data.control && (
            <section className="panel sales-panel">
              <h2>WIP ledger control</h2>
              <p>
                Open jobs {exactMoney(units(data.control.expected))} · ledger{" "}
                {exactMoney(units(data.control.ledger))} · difference{" "}
                {exactMoney(units(data.control.difference.replace(/^-/, "")))}
                {data.control.difference.startsWith("-")
                  ? " (ledger below jobs)"
                  : ""}
              </p>
              <p>
                Physical stock valuation excludes WIP; this dedicated asset
                holds issued material and allocated costs until completion.
              </p>
            </section>
          )}
          <div className="sales-title">
            {company.role === "administrator" && (
              <Button
                variant="outline"
                disabled={busy || data.jobs.length > 0}
                onClick={() => open("configure")}
              >
                Configure WIP account
              </Button>
            )}
            <Button
              disabled={busy || !data.configured}
              onClick={() => open("start")}
            >
              Start WIP job
            </Button>
            {finance && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => open("pool")}
              >
                Review expense cost pool
              </Button>
            )}
          </div>
          {!data.configured && (
            <p role="status">
              An administrator must select a dedicated, zero-balance WIP asset
              account before materials can be issued.
            </p>
          )}
          {action && (
            <form
              key={rid + action + allocation}
              className="panel sales-form"
              onSubmit={save}
            >
              <h2>
                {title[action]}
                {job ? " · " + job.reference : ""}
              </h2>
              <fieldset disabled={busy}>
                {action === "configure" && (
                  <>
                    <p>
                      Use an accountant-reviewed asset distinct from stock,
                      receivables and money accounts. Mapping freezes after the
                      first job.
                    </p>
                    <label>
                      WIP asset account
                      <select
                        name="wip_account"
                        required
                        defaultValue={data.settings?.wip_account ?? ""}
                      >
                        <option value="">Choose reviewed WIP asset</option>
                        {data.operations.accounts
                          .filter((a) => a.kind === "Asset")
                          .map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.code} · {a.name}
                            </option>
                          ))}
                      </select>
                    </label>
                  </>
                )}
                {!["configure", "pool"].includes(action) && (
                  <label>
                    WIP posting date
                    <input
                      name="date"
                      type="date"
                      defaultValue={today()}
                      max={today()}
                      required
                    />
                  </label>
                )}
                {action === "start" && (
                  <>
                    <label>
                      Job reference
                      <input name="reference" maxLength={80} required />
                    </label>
                    <label>
                      Reviewed recipe
                      <select
                        value={recipeId}
                        onChange={(e) => plan(e.target.value, planned)}
                        required
                      >
                        <option value="">Choose active recipe</option>
                        {data.operations.recipes
                          .filter((r) => r.active)
                          .map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      Planned output bottles
                      <input
                        value={planned}
                        onChange={(e) => plan(recipeId, e.target.value)}
                        inputMode="numeric"
                        pattern="[1-9][0-9]{0,5}"
                        required
                      />
                    </label>
                    <LocationPicker
                      locations={data.operations.locations}
                      label="WIP production location"
                    />
                    <p>
                      Recipe quantities below are starting estimates. Verify and
                      enter actual issued quantities. This consumes stock now
                      and posts its cost to WIP; it creates no finished bottles.
                    </p>
                    {recipe?.inputs.map((i) => (
                      <label key={i.item_id}>
                        Actual issued{" "}
                        {
                          data.operations.items.find((x) => x.id === i.item_id)
                            ?.name
                        }
                        <input
                          inputMode="decimal"
                          value={actual[i.item_id] ?? ""}
                          onChange={(e) =>
                            setActual({
                              ...actual,
                              [i.item_id]: e.target.value,
                            })
                          }
                          required
                        />
                      </label>
                    ))}
                  </>
                )}
                {action === "pool" && (
                  <>
                    <p>
                      Reserve the unallocated balance of an already recorded
                      expense. Review total actual allocation minutes from
                      approved labour/time evidence. This creates no wage, bill
                      or payment; elapsed run time is not automatically employee
                      time.
                    </p>
                    <label>
                      Recorded source expense
                      <select name="expense_id" required>
                        <option value="">Choose unreversed expense</option>
                        {data.operations.events
                          .filter(
                            (e) =>
                              e.kind === "expense" &&
                              !e.reversal_id &&
                              !data.pools.some((p) => p.expense_id === e.id),
                          )
                          .map((e) => (
                            <option key={e.id} value={e.id}>
                              {e.reference} · {e.amount}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      Cost category
                      <select name="category">
                        <option value="labour">Labour</option>
                        <option value="overhead">Overhead</option>
                      </select>
                    </label>
                    <label>
                      Total reviewed allocation minutes
                      <input
                        name="total_minutes"
                        inputMode="numeric"
                        pattern="[1-9][0-9]{0,7}"
                        required
                      />
                    </label>
                  </>
                )}
                {action === "allocate" && (
                  <>
                    <p>
                      Finance allocates only reviewed actual minutes. The server
                      calculates cost from the reserved expense and cumulative
                      minutes, including the final rounding remainder.
                    </p>
                    <label>
                      Reviewed cost pool
                      <select name="pool_id" required>
                        <option value="">Choose cost pool</option>
                        {data.pools
                          .filter(
                            (p) =>
                              p.used_minutes < p.total_minutes &&
                              data.operations.events.some(
                                (e) => e.id === p.expense_id && !e.reversal_id,
                              ),
                          )
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.expense_reference} ·{" "}
                              {p.total_minutes - p.used_minutes} minutes left
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      Actual reviewed job minutes
                      <input
                        name="minutes"
                        inputMode="numeric"
                        pattern="[1-9][0-9]{0,7}"
                        required
                      />
                    </label>
                  </>
                )}
                {action === "finish" && (
                  <>
                    <p>
                      Finish only after finance has reviewed all required
                      labour/overhead allocation. This transfers the job's
                      recorded WIP value to one finished lot, without consuming
                      raw materials again. Completion is full-job; partial
                      completion is not supported.
                    </p>
                    <label>
                      Finished batch reference
                      <input name="reference" maxLength={80} required />
                    </label>
                    <label>
                      Actual finished bottles
                      <input
                        name="output_quantity"
                        defaultValue={String(job?.planned_quantity ?? "")}
                        inputMode="numeric"
                        pattern="[1-9][0-9]{0,5}"
                        required
                      />
                    </label>
                    <label>
                      Finished lot code
                      <input name="lot" maxLength={80} required />
                    </label>
                    <label>
                      Actual finished expiry
                      <input name="expiry" type="date" required />
                    </label>
                  </>
                )}
                {action === "scrap" && (
                  <p>
                    Writes off the whole job to the reviewed waste expense
                    account. Consumed materials are not restored. Use only for
                    verified failed or spoiled WIP.
                  </p>
                )}
                {action === "reopen" && (
                  <p>
                    Requires a completely unused finished lot. Reverse sales,
                    transfers and later finished-lot allocations first. Its
                    inverse journal restores WIP; issued materials remain in the
                    job.
                  </p>
                )}
                {action === "cancel" && (
                  <p>
                    Correct every active WIP allocation first. Cancellation
                    restores the exact issued source quantities and costs with a
                    linked inverse journal; it retains the original job.
                  </p>
                )}
                {action === "reverse_allocation" && (
                  <p>
                    Job must be open. Correct the latest active use of the cost
                    pool first, across all jobs, to retain exact cumulative
                    rounding.
                  </p>
                )}
                <label>
                  Reviewed WIP reason
                  <textarea
                    name="reason"
                    minLength={3}
                    maxLength={400}
                    required
                  />
                </label>
                <label className="sales-check">
                  <input type="checkbox" required />I verified the actual
                  quantities, cost evidence, allocation basis and this WIP
                  action.
                </label>
                <Button type="submit">Save WIP action</Button>{" "}
                <Button
                  variant="outline"
                  type="button"
                  onClick={() => setAction(null)}
                >
                  Close WIP form
                </Button>
              </fieldset>
            </form>
          )}
          <section className="panel sales-panel">
            <h2>Manufacturing jobs</h2>
            {data.jobs.length === 0 ? (
              <p>No WIP jobs recorded.</p>
            ) : (
              data.jobs.map((j) => (
                <article className="planning-editor" key={j.id}>
                  <h3>
                    {j.reference} · {j.state}
                  </h3>
                  <p>
                    {j.date} · {j.recipe_snapshot.name} · planned{" "}
                    {j.planned_quantity} bottles ·{" "}
                    {locationName(data.operations.locations, j.location_id)} ·
                    version {j.version}
                  </p>
                  {j.cost !== null && (
                    <p>Recorded job cost {exactMoney(units(j.cost))}</p>
                  )}
                  <p>{j.notes}</p>
                  {j.state === "open" && finance && (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => open("scrap", j)}
                    >
                      Write off {j.reference}
                    </Button>
                  )}
                  {j.state === "open" && (
                    <>
                      {finance && (
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() => open("allocate", j)}
                        >
                          Allocate to {j.reference}
                        </Button>
                      )}{" "}
                      <Button disabled={busy} onClick={() => open("finish", j)}>
                        Finish {j.reference}
                      </Button>{" "}
                      {finance && (
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() => open("cancel", j)}
                        >
                          Cancel {j.reference}
                        </Button>
                      )}
                    </>
                  )}
                  {["completed", "scrapped"].includes(j.state) && finance && (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => open("reopen", j)}
                    >
                      Reopen {j.reference}
                    </Button>
                  )}
                </article>
              ))
            )}
          </section>
          {finance && (
            <>
              <section className="panel sales-panel">
                <h2>Reviewed cost pools</h2>
                {data.pools.map((p) => (
                  <p key={p.id}>
                    {p.expense_reference} · {p.category} · {p.used_minutes}/
                    {p.total_minutes} minutes · {exactMoney(units(p.allocated))}
                    /{exactMoney(units(p.total_cost))} allocated
                  </p>
                ))}
              </section>
              <section className="panel sales-panel">
                <h2>WIP allocation history</h2>
                {data.allocations.map((a) => (
                  <article key={a.id} className="planning-editor">
                    <p>
                      {data.jobs.find((j) => j.id === a.job_id)?.reference} ·{" "}
                      {a.date} · {a.minutes} minutes ·{" "}
                      {exactMoney(units(a.amount))} ·{" "}
                      {a.reversal_id ? "Corrected" : "Posted"}
                    </p>
                    <p>{a.notes}</p>
                    {!a.reversal_id && (
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          open(
                            "reverse_allocation",
                            data.jobs.find((j) => j.id === a.job_id)!,
                            a.id,
                          )
                        }
                      >
                        Correct allocation {a.id}
                      </Button>
                    )}
                  </article>
                ))}
              </section>
            </>
          )}
        </>
      )}
    </div>
  );
}
