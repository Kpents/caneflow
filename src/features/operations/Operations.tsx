import LocationPicker, { locationName } from "./LocationPicker";
import {
  useEffect,
  useRef,
  useState,
  lazy,
  Suspense,
  type FormEvent,
} from "react";
import { NavLink } from "react-router-dom";
import { Button } from "../../components/ui/button";
import type { CompanyAccess } from "../accounting/api";
import { exactMoney, units } from "../accounting/ledger";
import type { OperationsConnection } from "./api";
import {
  mappingKinds,
  perUnitCost,
  multiplyQuantity,
  type OperationsState,
  type Supplier,
  type StockItem,
  type Recipe,
  type Operation,
} from "./model";
import "./operations.css";
const Performance = lazy(() => import("./ManufacturingPerformance"));
export type OpsView = "purchases" | "inventory" | "production" | "setup";
const today = () => new Date().toISOString().slice(0, 10);
const money = (x: string | null) =>
  x === null ? "Restricted" : exactMoney(units(x));
const titles = {
  purchases: "Purchases & expenses",
  inventory: "Inventory",
  production: "Manufacturing",
  setup: "Operational setup",
};
type Kind =
  | "supplier"
  | "item"
  | "recipe"
  | "purchase"
  | "expense"
  | "cost_allocation"
  | "payment"
  | "opening"
  | "waste"
  | "production"
  | "reverse"
  | "settings";
interface Editor {
  kind: Kind;
  id: string;
  record?: Supplier | StockItem | Recipe;
  event?: Operation;
}
export function OperationsLanding({ view }: { view: OpsView | "reports" }) {
  return (
    <section className="panel sales-panel">
      <p className="eyebrow">SOCANE · INTERNAL PILOT</p>
      <h1>{view === "reports" ? "Financial reports" : titles[view]}</h1>
      <p>
        Sign in to use your company’s connected workspace. The public overview
        remains a separate demonstration.
      </p>
      <Button asChild>
        <NavLink to={`/workspace?view=${view}`}>Open {view} workspace</NavLink>
      </Button>
    </section>
  );
}
export default function Operations({
  connection,
  company,
  view,
}: {
  connection: OperationsConnection;
  company: CompanyAccess;
  view: OpsView;
}) {
  const [data, setData] = useState<OperationsState | null>(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [editor, setEditor] = useState<Editor | null>(null),
    [search, setSearch] = useState("");
  const keys = useRef(new Map<string, string>());
  const finance = ["administrator", "accountant"].includes(company.role);
  const produce = finance || company.role === "production";
  async function refresh() {
    setBusy(true);
    setError("");
    try {
      setData(await connection.read());
    } catch (e) {
      setData(null);
      setError(e instanceof Error ? e.message : "Unable to load operations.");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    let active = true;
    setData(null);
    setEditor(null);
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
  function open(
    kind: Kind,
    record?: Supplier | StockItem | Recipe,
    event?: Operation,
  ) {
    setEditor({ kind, id: record?.id ?? crypto.randomUUID(), record, event });
    setError("");
    setNotice("");
  }
  async function save(command: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    const raw = JSON.stringify(command);
    let key = keys.current.get(raw);
    if (!key) {
      key = crypto.randomUUID();
      keys.current.set(raw, key);
    }
    let saved = false;
    try {
      await connection.command(key, command);
      saved = true;
      setEditor(null);
      setNotice("Saved to the staff pilot workspace.");
      setData(await connection.read());
    } catch (e) {
      if (saved) {
        setData(null);
        setError(
          "Saved, but refresh failed. Reload operations before continuing.",
        );
      } else setError(e instanceof Error ? e.message : "Unable to save.");
    } finally {
      setBusy(false);
    }
  }
  const query = search.toLowerCase(),
    date = today();
  return (
    <div className="operations">
      <div className="sales-title">
        <div>
          <p className="eyebrow">SOCANE · INTERNAL STAFF PILOT</p>
          <h1>{titles[view]}</h1>
          <p>
            {company.name} · {company.role}
          </p>
        </div>
        <Button variant="outline" disabled={busy} onClick={refresh}>
          Reload operations
        </Button>
      </div>
      <div className="accounting-notice">
        <div>
          <b>
            {view === "production"
              ? "Record actual production"
              : view === "inventory"
                ? "Traceable stock batches"
                : "Controlled pilot records"}
          </b>
          <p>
            Enter reviewed staff data. Stock is costed by the actual lots
            consumed, using earliest expiry first. Posting is online-only and
            creates ledger entries. Record stock chronologically; production
            costs include material and packaging costs plus any recorded labour
            or overhead allocations.
          </p>
        </div>
      </div>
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
          {error ? "Reload to retry." : "Loading operations…"}
        </p>
      ) : (
        <>
          {!data.settings && finance && view !== "setup" && (
            <p className="ops-hint">
              Start with Operational setup. Until it is configured, sales remain
              a separate revenue/receipts workflow without stock or
              cost-of-goods entries.
            </p>
          )}
          <div className="sales-actions">
            {view === "purchases" && finance && (
              <>
                <Button disabled={busy} onClick={() => open("purchase")}>
                  Record received bill
                </Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => open("expense")}
                >
                  Record expense bill
                </Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => open("supplier")}
                >
                  Add supplier
                </Button>
              </>
            )}
            {view === "inventory" && (
              <>
                <Button disabled={busy} onClick={() => open("item")}>
                  Add stock item
                </Button>
                {finance && (
                  <>
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => open("opening")}
                    >
                      Enter opening stock
                    </Button>
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => open("waste")}
                    >
                      Record spoilage
                    </Button>
                  </>
                )}
              </>
            )}
            {view === "production" && produce && (
              <>
                <Button disabled={busy} onClick={() => open("production")}>
                  Record production batch
                </Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => open("recipe")}
                >
                  Add recipe
                </Button>
                {finance && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => open("cost_allocation")}
                  >
                    Allocate labour / overhead
                  </Button>
                )}
              </>
            )}
            {view === "setup" && company.role === "administrator" && (
              <Button
                disabled={busy || data.events.length > 0}
                onClick={() => open("settings")}
              >
                Configure operational accounts
              </Button>
            )}
          </div>
          {editor && (
            <OperationForm
              key={editor.id + editor.kind}
              editor={editor}
              data={data}
              busy={busy}
              onSave={save}
              onClose={() => setEditor(null)}
            />
          )}
          {view !== "setup" && (
            <label className="sales-toolbar">
              Search {view}
              <input
                aria-label={`Search ${view}`}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
          )}
          {view === "purchases" && finance && (
            <>
              <section className="panel sales-panel">
                <h2>Supplier bills & payments</h2>
                <p>
                  Received stock bills create stock and payables together.
                  Expense bills create expenses and payables. Record payments
                  separately; no money is transferred by this app.
                </p>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Reference / supplier</th>
                        <th>Date / due</th>
                        <th>Type</th>
                        <th>Amount / open</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.events
                        .filter(
                          (e) =>
                            ["purchase", "expense"].includes(e.kind) &&
                            `${e.reference} ${data.suppliers.find((s) => s.id === e.supplier_id)?.name}`
                              .toLowerCase()
                              .includes(query),
                        )
                        .map((e) => (
                          <tr key={e.id}>
                            <td>
                              <b>{e.reference}</b>
                              <br />
                              {
                                data.suppliers.find(
                                  (s) => s.id === e.supplier_id,
                                )?.name
                              }
                            </td>
                            <td>
                              {e.date}
                              <br />
                              {e.due_date}
                            </td>
                            <td>
                              {e.kind}
                              {e.reversal_id ? " · Reversed" : ""}
                            </td>
                            <td>
                              {money(e.amount)}
                              <br />
                              {e.reversal_id
                                ? "Reversed"
                                : exactMoney(
                                    units(e.amount ?? "0") -
                                      units(e.paid ?? "0"),
                                  )}
                            </td>
                            <td>
                              <div className="sales-actions">
                                {!e.reversal_id && (
                                  <>
                                    <Button
                                      variant="outline"
                                      disabled={
                                        busy ||
                                        units(e.paid ?? "0") ===
                                          units(e.amount ?? "0")
                                      }
                                      onClick={() =>
                                        open("payment", undefined, e)
                                      }
                                    >
                                      Record payment
                                    </Button>
                                    <Button
                                      variant="outline"
                                      disabled={
                                        busy || units(e.paid ?? "0") > 0n
                                      }
                                      onClick={() =>
                                        open("reverse", undefined, e)
                                      }
                                    >
                                      Reverse bill
                                    </Button>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
                {!data.events.some((e) =>
                  ["purchase", "expense"].includes(e.kind),
                ) && (
                  <p className="empty">
                    No supplier bills yet. Add a supplier, then record received
                    goods or an expense.
                  </p>
                )}
              </section>
              <section className="panel sales-panel">
                <h2>Payment history</h2>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Date / reference</th>
                        <th>Method</th>
                        <th>Amount</th>
                        <th>Status</th>
                        <th>Correction</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.events
                        .filter((e) => e.kind === "payment")
                        .map((e) => (
                          <tr key={e.id}>
                            <td>
                              {e.date}
                              <br />
                              {e.reference}
                            </td>
                            <td>{e.detail.method?.replaceAll("_", " ")}</td>
                            <td>{money(e.amount)}</td>
                            <td>{e.reversal_id ? "Reversed" : "Posted"}</td>
                            <td>
                              {!e.reversal_id && (
                                <Button
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() => open("reverse", undefined, e)}
                                >
                                  Reverse payment
                                </Button>
                              )}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </section>
              <section className="panel sales-panel">
                <h2>Suppliers</h2>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Contact</th>
                        <th>Status</th>
                        <th>Edit</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.suppliers
                        .filter((s) => s.name.toLowerCase().includes(query))
                        .map((s) => (
                          <tr key={s.id}>
                            <td>
                              {s.name}
                              <br />
                              {s.address}
                            </td>
                            <td>
                              {s.email}
                              <br />
                              {s.phone}
                            </td>
                            <td>{s.active ? "Active" : "Inactive"}</td>
                            <td>
                              <Button
                                variant="outline"
                                disabled={busy}
                                onClick={() => open("supplier", s)}
                              >
                                Edit supplier
                              </Button>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
          {view === "inventory" && (
            <>
              <div className="ops-metrics">
                <div className="panel">
                  <span>Stock items</span>
                  <b>{data.items.length}</b>
                </div>
                <div className="panel">
                  <span>Low stock</span>
                  <b>
                    {
                      data.items.filter(
                        (i) => i.active && units(i.on_hand) <= units(i.minimum),
                      ).length
                    }
                  </b>
                </div>
                <div className="panel">
                  <span>Expired lots on hand</span>
                  <b>
                    {
                      data.lots.filter(
                        (l) =>
                          units(l.remaining) > 0n &&
                          l.expires_on &&
                          l.expires_on < date,
                      ).length
                    }
                  </b>
                </div>
              </div>
              <section className="panel sales-panel">
                <h2>Stock items</h2>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Item / SKU</th>
                        <th>Type / unit</th>
                        <th>On hand</th>
                        <th>Minimum</th>
                        <th>Status</th>
                        <th>Edit</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.items
                        .filter((i) =>
                          `${i.name} ${i.sku}`.toLowerCase().includes(query),
                        )
                        .map((i) => (
                          <tr key={i.id}>
                            <td>
                              {i.name}
                              <br />
                              {i.sku}
                            </td>
                            <td>
                              {i.kind} · {i.unit}
                            </td>
                            <td>{i.on_hand}</td>
                            <td>{i.minimum}</td>
                            <td>
                              {!i.active
                                ? "Inactive"
                                : units(i.on_hand) <= units(i.minimum)
                                  ? "Low stock"
                                  : "Available"}
                            </td>
                            <td>
                              <Button
                                variant="outline"
                                disabled={busy}
                                onClick={() => open("item", i)}
                              >
                                Edit item
                              </Button>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
                <p>
                  On hand includes expired stock; only unexpired lots are
                  available for sale or production.
                </p>
              </section>
              <section className="panel sales-panel">
                <h2>Batches & expiry</h2>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Batch / item</th>
                        <th>Received</th>
                        <th>Expiry</th>
                        <th>Remaining</th>
                        {finance && <th>Remaining cost</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {data.lots
                        .filter(
                          (l) =>
                            units(l.remaining) > 0n &&
                            `${l.code} ${data.items.find((i) => i.id === l.item_id)?.name}`
                              .toLowerCase()
                              .includes(query),
                        )
                        .map((l) => (
                          <tr key={l.id}>
                            <td>
                              {l.code}
                              <br />
                              {data.items.find((i) => i.id === l.item_id)?.name}
                            </td>
                            <td>
                              {locationName(data.locations, l.location_id)}
                              <br />
                              {l.received_on}
                            </td>
                            <td>
                              {l.expires_on ?? "Not set"}
                              {l.expires_on && l.expires_on < date
                                ? " · Expired"
                                : ""}
                            </td>
                            <td>
                              {l.remaining}{" "}
                              {data.items.find((i) => i.id === l.item_id)?.unit}
                            </td>
                            {finance && <td>{money(l.remaining_value)}</td>}
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </section>
              {finance && (
                <EventHistory
                  data={data}
                  kinds={["opening", "waste"]}
                  busy={busy}
                  onReverse={(e) => open("reverse", undefined, e)}
                />
              )}
            </>
          )}
          {view === "production" && (
            <>
              <section className="panel sales-panel">
                <h2>Recipes</h2>
                <p>
                  Quantities are per one finished bottle. Units come from the
                  stock item. Recipe revisions are preserved on each production
                  event; no recipe quantities have been prefilled for SoCane.
                </p>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Name / revision</th>
                        <th>Output</th>
                        <th>Inputs per bottle</th>
                        <th>Status</th>
                        <th>Edit</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.recipes
                        .filter((r) => r.name.toLowerCase().includes(query))
                        .map((r) => (
                          <tr key={r.id}>
                            <td>
                              {r.name} · v{r.version}
                            </td>
                            <td>
                              {
                                data.items.find((i) => i.id === r.output_item)
                                  ?.name
                              }
                            </td>
                            <td>
                              {r.inputs.map((x) => {
                                const item = data.items.find(
                                  (i) => i.id === x.item_id,
                                );
                                return (
                                  <p key={x.item_id}>
                                    {item?.name}: {x.quantity} {item?.unit}
                                  </p>
                                );
                              })}
                            </td>
                            <td>{r.active ? "Active" : "Inactive"}</td>
                            <td>
                              {produce && (
                                <Button
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() => open("recipe", r)}
                                >
                                  Edit recipe
                                </Button>
                              )}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </section>
              <Suspense
                fallback={
                  <p role="status">Loading manufacturing performance…</p>
                }
              >
                <Performance data={data} />
              </Suspense>
              <EventHistory
                data={data}
                kinds={["production", "cost_allocation"]}
                busy={busy}
                onReverse={
                  finance ? (e) => open("reverse", undefined, e) : undefined
                }
              />
            </>
          )}
          {view === "setup" && (
            <section className="panel sales-panel">
              <h2>Operational account mappings</h2>
              <p>
                An administrator reviews these once before operational posting.
                After configuration, every newly posted sales invoice must have
                usable finished stock; cost of goods sold posts in the same
                transaction. Mappings freeze after the first operation.
              </p>
              <dl className="ops-statement">
                {Object.keys(mappingKinds).map((k) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>
                      {data.settings
                        ? (data.accounts.find(
                            (a) =>
                              a.id ===
                              data.settings?.[k as keyof typeof mappingKinds],
                          )?.name ?? "Unavailable")
                        : "Not configured"}
                    </dd>
                  </div>
                ))}
              </dl>
              <p>
                For the pilot use one stock location, actual lot costs and
                material/packaging costs. Allocate reviewed labour or overhead
                expense bills before using finished stock. Transfers and
                multi-location stock remain later work.
              </p>
            </section>
          )}
        </>
      )}
    </div>
  );
}
function EventHistory({
  data,
  kinds,
  busy,
  onReverse,
}: {
  data: OperationsState;
  kinds: string[];
  busy: boolean;
  onReverse?: (e: Operation) => void;
}) {
  return (
    <section className="panel sales-panel">
      <h2>
        {kinds.includes("production")
          ? "Production batches"
          : "Stock adjustments"}
      </h2>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Date / reference</th>
              <th>Type / notes</th>
              <th>Material cost</th>
              {kinds.includes("production") && (
                <th>Output / material cost per bottle</th>
              )}
              <th>Status</th>
              {onReverse && <th>Correction</th>}
            </tr>
          </thead>
          <tbody>
            {data.events
              .filter((e) => kinds.includes(e.kind))
              .map((e) => (
                <tr key={e.id}>
                  <td>
                    {e.date}
                    <br />
                    {e.reference}
                  </td>
                  <td>
                    {e.kind}
                    <br />
                    {e.detail.notes}
                  </td>
                  <td>{money(e.amount)}</td>
                  {kinds.includes("production") && (
                    <td>
                      {e.detail.inbound?.[0]?.lot}
                      <br />
                      {e.detail.inbound?.[0]?.quantity ?? "—"} bottles
                      {e.kind === "production" &&
                        data.lots.find((l) => l.event_id === e.id)?.value && (
                          <p>
                            Recorded lot cost{" "}
                            {money(
                              data.lots.find((l) => l.event_id === e.id)!.value,
                            )}{" "}
                            · includes allocations
                            <br />
                            Recorded lot cost per bottle{" "}
                            {money(
                              perUnitCost(
                                data.lots.find((l) => l.event_id === e.id)!
                                  .value!,
                                e.detail.inbound![0].quantity,
                              ),
                            )}
                          </p>
                        )}
                      <br />
                      {e.amount !== null && e.detail.inbound?.[0]?.quantity
                        ? money(
                            perUnitCost(e.amount, e.detail.inbound[0].quantity),
                          )
                        : "Cost restricted"}
                    </td>
                  )}
                  <td>{e.reversal_id ? "Reversed" : "Posted"}</td>
                  {onReverse && (
                    <td>
                      {!e.reversal_id && (
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() => onReverse(e)}
                        >
                          Reverse operation
                        </Button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
function OperationForm({
  editor,
  data,
  busy,
  onSave,
  onClose,
}: {
  editor: Editor;
  data: OperationsState;
  busy: boolean;
  onSave: (c: Record<string, unknown>) => Promise<void>;
  onClose: () => void;
}) {
  const { kind, record, event } = editor;
  const item = record as StockItem | undefined,
    recipe = record as Recipe | undefined,
    supplier = record as Supplier | undefined;
  const [itemKind, setItemKind] = useState(item?.kind ?? "raw"),
    [inputs, setInputs] = useState<{ item_id: string; quantity: string }[]>(
      kind === "recipe" && recipe
        ? recipe.inputs
        : [{ item_id: "", quantity: "" }],
    );
  const [lines, setLines] = useState([
    { item_id: "", quantity: "", unit_cost: "", lot: "", expiry: "" },
  ]);
  const [recipeId, setRecipeId] = useState(""),
    [output, setOutput] = useState("1"),
    [actual, setActual] = useState<Record<string, string>>({});
  const selectedRecipe = data.recipes.find((r) => r.id === recipeId);
  function plan(id: string, q: string) {
    setRecipeId(id);
    setOutput(q);
    const r = data.recipes.find((x) => x.id === id);
    const values: Record<string, string> = {};
    for (const x of r?.inputs ?? []) {
      try {
        values[x.item_id] = multiplyQuantity(x.quantity, q);
      } catch {
        values[x.item_id] = "";
      }
    }
    setActual(values);
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const c: Record<string, unknown> = {
      action: kind,
      id: editor.id,
      ...Object.fromEntries(f),
    };
    if (record || ["supplier", "item", "recipe"].includes(kind))
      c.version = record?.version ?? 0;
    if (kind === "supplier" || kind === "item" || kind === "recipe")
      c.active = f.get("active") === "on";
    if (kind === "item") {
      c.kind = itemKind;
      if (itemKind === "finished") c.unit = "piece";
    }
    if (kind === "recipe") c.inputs = inputs;
    if (kind === "purchase" || kind === "opening") c.lines = lines;
    if (kind === "payment") c.document_id = event?.id ?? f.get("document_id");
    if (kind === "reverse") {
      c.event_id = event?.id;
      c.reference = `Reverse ${event?.reference ?? ""}`.slice(0, 80);
    }
    if (kind === "production") {
      c.recipe_id = recipeId;
      c.recipe_version = selectedRecipe?.version;
      c.output_quantity = output;
      c.inputs = selectedRecipe?.inputs.map((x) => ({
        item_id: x.item_id,
        quantity: actual[x.item_id] ?? "",
      }));
    }
    onSave(c);
  }
  const label: Record<Kind, string> = {
    supplier: record ? "Edit supplier" : "Add supplier",
    item: record ? "Edit stock item" : "Add stock item",
    recipe: record ? "Edit recipe" : "Add recipe",
    purchase: "Record received supplier bill",
    expense: "Record expense bill",
    cost_allocation: "Allocate recorded labour or overhead",
    payment: "Record supplier payment",
    opening: "Enter reviewed opening stock",
    waste: "Record stock spoilage",
    production: "Record actual production batch",
    reverse: "Reverse posted operation",
    settings: "Configure operational accounts",
  };
  const posting = !["supplier", "item", "recipe", "settings"].includes(kind);
  const selectItems = (items: StockItem[]) =>
    items.map((i) => (
      <option key={i.id} value={i.id}>
        {i.name} · {i.unit}
      </option>
    ));
  const decimalField = (name: string, title: string, value?: string) => (
    <label>
      {title}
      <input
        name={name}
        inputMode="decimal"
        pattern="(0|[1-9][0-9]{0,9})(\.[0-9]{1,4})?"
        defaultValue={value}
        required
      />
    </label>
  );
  return (
    <form className="panel sales-form" onSubmit={submit}>
      <h2>{label[kind]}</h2>
      {posting && (
        <p>
          Review before posting. Posted facts stay in history; corrections use
          linked reversals. Amounts are GHS. No real money is transferred.
        </p>
      )}
      {event && (
        <p>
          <b>{event.reference}</b> · {event.date} · {money(event.amount)}
        </p>
      )}
      <fieldset disabled={busy}>
        {["purchase", "opening", "production", "waste"].includes(kind) && (
          <LocationPicker
            locations={data.locations}
            label={
              kind === "production"
                ? "Production input and output location"
                : "Storage location"
            }
          />
        )}
        {posting && (
          <label>
            Date
            <input
              type="date"
              name="date"
              defaultValue={today()}
              max={today()}
              required
            />
          </label>
        )}
        {posting && kind !== "reverse" && (
          <label>
            Reference
            <input name="reference" maxLength={80} required />
          </label>
        )}
        {["purchase", "expense"].includes(kind) && (
          <>
            <label>
              Supplier
              <select name="supplier_id" aria-label="Supplier" required>
                <option value="">Choose supplier</option>
                {data.suppliers
                  .filter((s) => s.active)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Due date
              <input
                type="date"
                name="due_date"
                defaultValue={today()}
                required
              />
            </label>
          </>
        )}
        {kind === "supplier" && (
          <>
            <label>
              Name
              <input
                name="name"
                defaultValue={supplier?.name}
                maxLength={150}
                required
              />
            </label>
            <label>
              Phone
              <input
                name="phone"
                maxLength={50}
                defaultValue={supplier?.phone}
              />
            </label>
            <label>
              Email
              <input
                name="email"
                type="email"
                maxLength={254}
                defaultValue={supplier?.email}
              />
            </label>
            <label>
              Address
              <textarea
                name="address"
                maxLength={500}
                defaultValue={supplier?.address}
              />
            </label>
          </>
        )}
        {kind === "item" && (
          <>
            <label>
              Name
              <input
                name="name"
                defaultValue={item?.name}
                maxLength={150}
                required
              />
            </label>
            <label>
              SKU
              <input
                name="sku"
                defaultValue={item?.sku}
                pattern="[A-Z0-9-]{1,40}"
                required
              />
            </label>
            <label>
              Stock type
              <select
                aria-label="Stock type"
                value={itemKind}
                onChange={(e) =>
                  setItemKind(e.target.value as StockItem["kind"])
                }
              >
                <option value="raw">Raw material</option>
                <option value="packaging">Packaging</option>
                <option value="finished">Finished product</option>
              </select>
            </label>
            <label>
              Unit
              <select
                name="unit"
                aria-label="Unit"
                defaultValue={item?.unit ?? "kg"}
                disabled={itemKind === "finished"}
              >
                <option value="kg">kg</option>
                <option value="litre">litre</option>
                <option value="piece">piece</option>
              </select>
              {itemKind === "finished" && (
                <small>Finished output uses whole pieces.</small>
              )}
            </label>
            {itemKind === "finished" && (
              <label>
                Sales product
                <select
                  name="product_id"
                  aria-label="Sales product"
                  defaultValue={item?.product_id ?? ""}
                  required
                >
                  <option value="">Choose product variant</option>
                  {data.products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} · {p.size_ml} ml · {p.sku}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {decimalField("minimum", "Minimum stock", item?.minimum ?? "0")}
          </>
        )}
        {(kind === "purchase" || kind === "opening") && (
          <div className="ops-rows">
            <h3>Received stock</h3>
            <p>
              Use one row per item/batch. Each batch code is unique. For opening
              stock, enter only reviewed quantities and their actual unit cost.
            </p>
            {lines.map((l, i) => (
              <div className="ops-input-row" key={i}>
                <label>
                  Item {i + 1}
                  <select
                    aria-label={`Received item ${i + 1}`}
                    value={l.item_id}
                    onChange={(e) =>
                      setLines(
                        lines.map((x, n) =>
                          n === i ? { ...x, item_id: e.target.value } : x,
                        ),
                      )
                    }
                    required
                  >
                    <option value="">Choose stock item</option>
                    {selectItems(data.items.filter((x) => x.active))}
                  </select>
                </label>
                {(["quantity", "unit_cost", "lot", "expiry"] as const).map(
                  (k) => (
                    <label key={k}>
                      {k === "unit_cost"
                        ? "Unit cost (GHS)"
                        : k === "lot"
                          ? "Batch code"
                          : k === "expiry"
                            ? "Expiry (optional)"
                            : "Quantity"}
                      <input
                        aria-label={`${k} ${i + 1}`}
                        type={k === "expiry" ? "date" : "text"}
                        inputMode={
                          k === "quantity" || k === "unit_cost"
                            ? "decimal"
                            : undefined
                        }
                        pattern={
                          k === "quantity" || k === "unit_cost"
                            ? "(0|[1-9][0-9]{0,9})(\.[0-9]{1,4})?"
                            : undefined
                        }
                        maxLength={k === "lot" ? 80 : undefined}
                        value={l[k]}
                        onChange={(e) =>
                          setLines(
                            lines.map((x, n) =>
                              n === i ? { ...x, [k]: e.target.value } : x,
                            ),
                          )
                        }
                        required={k !== "expiry"}
                      />
                    </label>
                  ),
                )}
                <div className="ops-line-actions">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={lines.length === 1}
                    onClick={() => setLines(lines.filter((_, n) => n !== i))}
                  >
                    Remove received line {i + 1}
                  </Button>
                </div>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              disabled={lines.length >= 40}
              onClick={() =>
                setLines([
                  ...lines,
                  {
                    item_id: "",
                    quantity: "",
                    unit_cost: "",
                    lot: "",
                    expiry: "",
                  },
                ])
              }
            >
              Add received line
            </Button>
          </div>
        )}
        {kind === "cost_allocation" && (
          <>
            <p>
              Reclassify an already recorded expense into a complete, unused
              production lot. This changes inventory cost and reduces the source
              expense; it does not create another bill or payment.
            </p>
            <label>
              Production batch
              <select name="batch_id" required>
                <option value="">Choose unused output</option>
                {data.events
                  .filter(
                    (e) =>
                      e.kind === "production" &&
                      !e.reversal_id &&
                      data.lots.some(
                        (l) =>
                          l.event_id === e.id &&
                          l.remaining === l.quantity &&
                          l.remaining_value === l.value,
                      ),
                  )
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.reference}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Source expense bill
              <select name="expense_id" required>
                <option value="">Choose recorded expense</option>
                {data.events
                  .filter((e) => e.kind === "expense" && !e.reversal_id)
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.reference} · {e.amount} GHS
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
              Allocation amount GHS
              <input
                name="amount"
                required
                inputMode="decimal"
                pattern="(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?"
              />
            </label>
          </>
        )}
        {kind === "expense" && (
          <>
            <label>
              Expense account
              <select
                name="expense_account"
                aria-label="Expense account"
                required
              >
                <option value="">Choose operating expense account</option>
                {data.accounts
                  .filter(
                    (a) =>
                      a.kind === "Expense" &&
                      a.id !== data.settings?.cogs &&
                      a.id !== data.settings?.waste,
                  )
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} · {a.name}
                    </option>
                  ))}
              </select>
            </label>
            {decimalField("amount", "Expense amount (GHS)")}
          </>
        )}
        {kind === "payment" && (
          <>
            {!event && (
              <label>
                Bill
                <select name="document_id" aria-label="Bill" required>
                  {data.events
                    .filter(
                      (e) =>
                        ["purchase", "expense"].includes(e.kind) &&
                        !e.reversal_id,
                    )
                    .map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.reference}
                      </option>
                    ))}
                </select>
              </label>
            )}
            {decimalField("amount", "Payment amount (GHS)")}
            <label>
              Paid from
              <select name="method" aria-label="Paid from">
                <option value="cash">Cash</option>
                <option value="bank">Bank</option>
                <option value="mobile_money">Mobile money</option>
              </select>
            </label>
          </>
        )}
        {kind === "waste" && (
          <>
            <label>
              Stock item
              <select name="item_id" aria-label="Spoiled item" required>
                <option value="">Choose item</option>
                {selectItems(data.items.filter((i) => i.active))}
              </select>
            </label>
            {decimalField("quantity", "Spoiled quantity")}
            <p className="ops-hint sales-wide">
              Expired lots are consumed first by expiry. Record the actual
              spoilage; it is charged to the reviewed wastage account.
            </p>
          </>
        )}
        {kind === "recipe" && (
          <>
            <label>
              Recipe name
              <input
                name="name"
                defaultValue={recipe?.name}
                maxLength={150}
                required
              />
            </label>
            <label>
              One output bottle
              <select
                name="output_item"
                aria-label="Recipe output"
                defaultValue={recipe?.output_item ?? ""}
                required
              >
                <option value="">Choose finished stock item</option>
                {selectItems(
                  data.items.filter((i) => i.kind === "finished" && i.active),
                )}
              </select>
            </label>
            <div className="ops-rows">
              <h3>Inputs per one output bottle</h3>
              {inputs.map((x, i) => (
                <div className="ops-input-row" key={i}>
                  <label>
                    Ingredient {i + 1}
                    <select
                      aria-label={`Ingredient ${i + 1}`}
                      value={x.item_id}
                      onChange={(e) =>
                        setInputs(
                          inputs.map((v, n) =>
                            n === i ? { ...v, item_id: e.target.value } : v,
                          ),
                        )
                      }
                      required
                    >
                      <option value="">Choose input</option>
                      {selectItems(
                        data.items.filter(
                          (i) => i.kind !== "finished" && i.active,
                        ),
                      )}
                    </select>
                  </label>
                  <label>
                    Quantity per bottle
                    <input
                      aria-label={`Recipe quantity ${i + 1}`}
                      inputMode="decimal"
                      pattern="(0|[1-9][0-9]{0,9})(\.[0-9]{1,4})?"
                      value={x.quantity}
                      onChange={(e) =>
                        setInputs(
                          inputs.map((v, n) =>
                            n === i ? { ...v, quantity: e.target.value } : v,
                          ),
                        )
                      }
                      required
                    />
                  </label>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={inputs.length === 1}
                    onClick={() => setInputs(inputs.filter((_, n) => n !== i))}
                  >
                    Remove ingredient {i + 1}
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                disabled={inputs.length >= 40}
                onClick={() =>
                  setInputs([...inputs, { item_id: "", quantity: "" }])
                }
              >
                Add ingredient
              </Button>
            </div>
          </>
        )}
        {kind === "production" && (
          <>
            <label>
              Recipe
              <select
                aria-label="Production recipe"
                value={recipeId}
                onChange={(e) => plan(e.target.value, output)}
                required
              >
                <option value="">Choose reviewed recipe</option>
                {data.recipes
                  .filter((r) => r.active)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} · v{r.version}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Actual bottles produced
              <input
                aria-label="Actual bottles produced"
                value={output}
                onChange={(e) => plan(recipeId, e.target.value)}
                inputMode="numeric"
                pattern="[1-9][0-9]{0,5}"
                required
              />
            </label>
            <label>
              Output batch code
              <input name="lot" maxLength={80} required />
            </label>
            <label>
              Output expiry
              <input name="expiry" type="date" required />
            </label>
            <div className="ops-rows">
              <h3>Actual consumption</h3>
              <p>
                Recipe quantities are suggested. Edit actual use if needed and
                explain differences in notes.
              </p>
              {selectedRecipe?.inputs.map((x) => {
                const i = data.items.find((i) => i.id === x.item_id);
                return (
                  <label key={x.item_id}>
                    {i?.name} · {i?.unit}
                    <input
                      aria-label={`Actual ${i?.name}`}
                      inputMode="decimal"
                      pattern="(0|[1-9][0-9]{0,9})(\.[0-9]{1,4})?"
                      value={actual[x.item_id] ?? ""}
                      onChange={(e) =>
                        setActual({ ...actual, [x.item_id]: e.target.value })
                      }
                      required
                    />
                  </label>
                );
              })}
            </div>
          </>
        )}
        {kind === "reverse" && (
          <label className="sales-wide">
            Correction reason
            <input name="reason" minLength={3} maxLength={400} required />
          </label>
        )}
        {kind === "settings" && (
          <>
            <p className="ops-hint sales-wide">
              Review with your accountant before saving. Once configured, sales
              require finished stock and post cost of goods sold. Mappings
              cannot change after the first operation.
            </p>
            {Object.entries(mappingKinds).map(([k, type]) => (
              <label key={k}>
                {k} account
                <select
                  name={k}
                  aria-label={`${k} account`}
                  defaultValue={
                    data.settings?.[k as keyof typeof mappingKinds] ?? ""
                  }
                  required
                >
                  <option value="">Choose {type.toLowerCase()} account</option>
                  {data.accounts
                    .filter((a) => a.kind === type)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} · {a.name}
                      </option>
                    ))}
                </select>
              </label>
            ))}
          </>
        )}
        {["supplier", "item", "recipe"].includes(kind) && (
          <label className="sales-check">
            <input
              type="checkbox"
              name="active"
              defaultChecked={record?.active ?? true}
            />
            Active / reviewed
          </label>
        )}
        {posting && kind !== "reverse" && (
          <label className="sales-wide">
            Notes / variance explanation
            <textarea
              name="notes"
              maxLength={500}
              required={kind === "waste"}
            />
          </label>
        )}
        <div className="sales-actions sales-wide">
          <Button type="submit">
            {busy ? "Saving…" : posting ? "Post " + kind : "Save " + kind}
          </Button>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
