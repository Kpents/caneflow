import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "../../components/ui/button";
import type { CompanyAccess } from "../accounting/api";
import { units, exactMoney } from "../accounting/ledger";
import { csvText } from "../../lib/csv";
import LocationPicker, {
  locationName,
  type StorageLocation,
} from "./LocationPicker";
import type { LocationConnection, LocationState } from "./location-api";
import type { Operation } from "./model";
import "./operations.css";
const today = () => new Date().toISOString().slice(0, 10);
export default function StorageLocations({
  connection,
  company,
}: {
  connection: LocationConnection;
  company: CompanyAccess;
}) {
  const [data, setData] = useState<LocationState | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [filter, setFilter] = useState("all"),
    [source, setSource] = useState(""),
    [moveId, setMoveId] = useState(crypto.randomUUID()),
    [editor, setEditor] = useState<StorageLocation | null>(null),
    [correct, setCorrect] = useState<Operation | null>(null);
  const keys = useRef(new Map<string, string>()),
    admin = company.role === "administrator",
    finance = admin || company.role === "accountant";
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
      setSource("");
      setCorrect(null);
      setEditor(null);
    } catch (e) {
      setData(null);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function save(command: Record<string, unknown>) {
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
      setSource("");
      setCorrect(null);
      setEditor(null);
      setMoveId(crypto.randomUUID());
      setData(await connection.read());
      keys.current.delete(serialized);
      setNotice(
        "Storage record saved. Transfers preserve total stock cost and create no journal.",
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
  const lot = data?.lots.find((l) => l.id === source),
    location = (id: string | null | undefined) =>
      locationName(data?.locations, id);
  function transfer(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!lot) return;
    const f = Object.fromEntries(new FormData(e.currentTarget));
    void save({
      ...f,
      action: "transfer",
      id: moveId,
      lot_id: lot.id,
      source_location_id: lot.location_id ?? null,
      expected_remaining: lot.remaining,
      confirmed: true,
    });
  }
  function exportLots() {
    if (!data) return;
    const text = [
      [
        "Item",
        "Batch",
        "Location",
        "Remaining",
        "Unit",
        "Expiry",
        ...(finance ? ["Remaining cost GHS"] : []),
      ],
      ...data.lots
        .filter(
          (l) =>
            units(l.remaining) > 0n &&
            (filter === "all" || (l.location_id ?? "") === filter),
        )
        .map((l) => [
          data.items.find((i) => i.id === l.item_id)?.name ?? l.item_id,
          l.code,
          location(l.location_id),
          l.remaining,
          data.items.find((i) => i.id === l.item_id)?.unit ?? "",
          l.expires_on ?? "",
          ...(finance ? [l.remaining_value ?? ""] : []),
        ]),
    ]
      .map((row) => row.map((value) => csvText(String(value))).join(","))
      .join("\r\n");
    const url = URL.createObjectURL(
      new Blob([text], { type: "text/csv;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "caneflow-stock-by-location.csv";
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="operations-page">
      <div className="section-heading">
        <div>
          <h1>Storage locations & transfers</h1>
          <p>
            Record physical movement of existing lots. Original expiry and exact
            cost are preserved; no income, expense or payment is posted.
          </p>
        </div>
        <Button variant="outline" disabled={busy} onClick={() => void reload()}>
          Reload storage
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
          {error ? "Reload storage to continue." : "Loading storage…"}
        </p>
      ) : (
        <>
          <section className="panel sales-panel">
            <h2>Locations</h2>
            <p>
              Unassigned holds existing lots whose physical location has not
              been recorded. Staff must enter actual locations; creating a
              location moves no stock. Sales and production consume only from
              the location selected on that transaction.
            </p>
            {admin && (
              <Button
                disabled={busy}
                onClick={() =>
                  setEditor({
                    id: crypto.randomUUID(),
                    code: "",
                    name: "",
                    active: true,
                    version: 0,
                  })
                }
              >
                Add location
              </Button>
            )}
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Code / name</th>
                    <th>Status</th>
                    {admin && <th>Manage</th>}
                  </tr>
                </thead>
                <tbody>
                  {data.locations.map((l) => (
                    <tr key={l.id}>
                      <td>
                        {l.code} · {l.name}
                      </td>
                      <td>{l.active ? "Active" : "Inactive"}</td>
                      {admin && (
                        <td>
                          <Button
                            variant="outline"
                            disabled={busy}
                            onClick={() => setEditor(l)}
                          >
                            Edit {l.code}
                          </Button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {editor && (
              <form
                key={editor.id + ":" + editor.version}
                className="planning-editor"
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  void save({
                    action: "location",
                    id: editor.id,
                    version: editor.version,
                    code: f.get("code"),
                    name: f.get("name"),
                    active: f.get("active") === "on",
                  });
                }}
              >
                <h3>{editor.version ? "Edit location" : "New location"}</h3>
                <fieldset disabled={busy}>
                  <label>
                    Location code
                    <input
                      name="code"
                      defaultValue={editor.code}
                      pattern="[A-Z0-9-]{1,30}"
                      maxLength={30}
                      required
                    />
                  </label>
                  <label>
                    Location name
                    <input
                      name="name"
                      defaultValue={editor.name}
                      maxLength={100}
                      required
                    />
                  </label>
                  <label className="sales-check">
                    <input
                      name="active"
                      type="checkbox"
                      defaultChecked={editor.active}
                    />
                    Active location
                  </label>
                  <p>
                    Move all remaining stock before deactivation. Historical
                    locations are retained.
                  </p>
                  <Button type="submit">Save location</Button>{" "}
                  <Button
                    variant="outline"
                    onClick={() => setEditor(null)}
                    type="button"
                  >
                    Close location editor
                  </Button>
                </fieldset>
              </form>
            )}
          </section>
          <section className="panel sales-panel">
            <h2>Stock by location</h2>
            <label>
              Filter stock location
              <select
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="all">All locations</option>
                <option value="">Unassigned</option>
                {data.locations.map((l) => (
                  <option value={l.id} key={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </label>
            <Button variant="outline" onClick={exportLots}>
              Export stock by location
            </Button>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Batch / item</th>
                    <th>Location</th>
                    <th>Available</th>
                    <th>Expiry</th>
                    {finance && <th>Cost GHS</th>}
                    <th>Move</th>
                  </tr>
                </thead>
                <tbody>
                  {data.lots
                    .filter(
                      (l) =>
                        units(l.remaining) > 0n &&
                        (filter === "all" || (l.location_id ?? "") === filter),
                    )
                    .map((l) => (
                      <tr key={l.id}>
                        <td>
                          {l.code}
                          <br />
                          {data.items.find((i) => i.id === l.item_id)?.name}
                        </td>
                        <td>{location(l.location_id)}</td>
                        <td>
                          {l.remaining}{" "}
                          {data.items.find((i) => i.id === l.item_id)?.unit}
                        </td>
                        <td>
                          {l.expires_on ?? "Not set"}
                          {l.expires_on && l.expires_on < today()
                            ? " · Expired"
                            : ""}
                        </td>
                        {finance && (
                          <td>
                            {l.remaining_value === null
                              ? "Restricted"
                              : exactMoney(units(l.remaining_value))}
                          </td>
                        )}
                        <td>
                          <Button
                            disabled={busy}
                            variant="outline"
                            onClick={() => {
                              setSource(l.id);
                              setMoveId(crypto.randomUUID());
                              setCorrect(null);
                            }}
                          >
                            Transfer {l.code}
                          </Button>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </section>
          {lot && (
            <form key={moveId} className="panel sales-form" onSubmit={transfer}>
              <h2>Transfer {lot.code}</h2>
              <p>
                From {location(lot.location_id)} · available {lot.remaining}.
                Original expiry {lot.expires_on ?? "not set"}. Transferring
                expired stock does not make it usable.
              </p>
              <fieldset disabled={busy}>
                <label>
                  Transfer date
                  <input
                    name="date"
                    type="date"
                    defaultValue={today()}
                    max={today()}
                    required
                  />
                </label>
                <label>
                  Transfer reference
                  <input name="reference" required maxLength={80} />
                </label>
                <LocationPicker
                  locations={data.locations}
                  label="Destination location"
                />
                <label>
                  Transfer quantity
                  <input
                    name="quantity"
                    inputMode="decimal"
                    pattern="[0-9]+(\.[0-9]{1,4})?"
                    required
                  />
                </label>
                <label>
                  Destination batch code
                  <input name="destination_code" maxLength={80} required />
                </label>
                <label>
                  Transfer reason
                  <textarea
                    name="reason"
                    minLength={3}
                    maxLength={400}
                    required
                  />
                </label>
                <label className="sales-check">
                  <input type="checkbox" required />I verified the actual
                  physical move, quantity, destination and unchanged expiry.
                </label>
                <Button type="submit">Record transfer</Button>{" "}
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setSource("")}
                >
                  Close transfer
                </Button>
              </fieldset>
            </form>
          )}
          <section className="panel sales-panel">
            <h2>Transfer history</h2>
            {data.transfers.length === 0 ? (
              <p>No transfers recorded.</p>
            ) : (
              data.transfers.map((t) => (
                <article className="planning-editor" key={t.id}>
                  <h3>
                    {t.reference} ·{" "}
                    {t.transfer_reversed_on ? "Corrected" : "Recorded"}
                  </h3>
                  <p>
                    {t.date} ·{" "}
                    {location(t.detail.source_location_id as string | null)} →{" "}
                    {location(t.detail.location_id as string | null)}
                  </p>
                  <p>
                    {(t.detail.consumed as { quantity: string }[] | undefined)
                      ?.map((x) => x.quantity)
                      .join(", ")}{" "}
                    · {t.detail.reason as string}
                  </p>
                  {t.transfer_reversed_on ? (
                    <p>
                      Correction date {t.transfer_reversed_on} ·{" "}
                      {t.transfer_correction_reason as string}
                    </p>
                  ) : (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        setCorrect(t);
                        setSource("");
                      }}
                    >
                      Correct {t.reference}
                    </Button>
                  )}
                </article>
              ))
            )}
          </section>
          {correct && (
            <form
              className="panel sales-form"
              onSubmit={(e) => {
                e.preventDefault();
                const f = Object.fromEntries(new FormData(e.currentTarget));
                void save({
                  ...f,
                  action: "reverse_transfer",
                  id: correct.id,
                  event_id: correct.id,
                  confirmed: true,
                });
              }}
            >
              <h2>Correct transfer {correct.reference}</h2>
              <p>
                Restores the original source only if destination stock is
                completely unused and unchanged. Reverse downstream movements
                first. Original history remains.
              </p>
              <fieldset disabled={busy}>
                <label>
                  Correction date
                  <input
                    name="date"
                    type="date"
                    defaultValue={today()}
                    max={today()}
                    required
                  />
                </label>
                <label>
                  Correction reason
                  <textarea
                    name="reason"
                    minLength={3}
                    maxLength={400}
                    required
                  />
                </label>
                <label className="sales-check">
                  <input type="checkbox" required />I verified the physical
                  correction.
                </label>
                <Button type="submit">Record transfer correction</Button>{" "}
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setCorrect(null)}
                >
                  Close correction
                </Button>
              </fieldset>
            </form>
          )}
        </>
      )}
    </div>
  );
}
