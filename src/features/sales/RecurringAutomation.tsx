import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "../../components/ui/button";
import type { SalesConnection } from "./api";
export interface AutomationState {
  available: boolean;
  due_schedules: number;
  settings: null | {
    enabled: boolean;
    owner_id: string;
    version: number;
    max_per_run: number;
    last_run_at: string | null;
    last_status: string;
    generated: number;
    reason: string;
  };
}
export default function RecurringAutomation({
  connection,
}: {
  connection: SalesConnection;
}) {
  const [data, setData] = useState<AutomationState | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [enabled, setEnabled] = useState("false"),
    [limit, setLimit] = useState("3");
  const keys = useRef(new Map<string, string>());
  function accept(d: AutomationState) {
    setData(d);
    setEnabled(String(d.settings?.enabled ?? false));
    setLimit(String(d.settings?.max_per_run ?? 3));
  }
  useEffect(() => {
    let active = true;
    connection
      .automation()
      .then((d) => {
        if (active) accept(d);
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
      accept(await connection.automation());
    } catch (e) {
      setData(null);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!data || busy) return;
    const form = e.currentTarget;
    const f = Object.fromEntries(new FormData(form)),
      command = {
        enabled: enabled === "true",
        version: data.settings?.version ?? 0,
        max_per_run: Number(limit),
        reason: f.reason,
        confirmed: true,
      },
      serialized = JSON.stringify(command);
    if (!keys.current.has(serialized))
      keys.current.set(serialized, crypto.randomUUID());
    setBusy(true);
    setError("");
    setNotice("");
    let committed = false;
    try {
      await connection.configureAutomation(
        keys.current.get(serialized)!,
        command,
      );
      committed = true;
      form.reset();
      accept(await connection.automation());
      keys.current.delete(serialized);
      setNotice(
        "Automatic draft policy saved. Posting, sending and collection still require staff action.",
      );
    } catch (e) {
      if (committed) setData(null);
      setError(
        (committed
          ? "Saved, but status refresh failed. Reload before continuing. "
          : "") + (e as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel sales-panel">
      <h2>Automatic recurring drafts</h2>
      <p>
        Administrator opt-in only. The backend checks approximately every 15
        minutes while available, generates at most one due occurrence per active
        schedule per check, and catches up gradually. Drafts use current
        reviewed prices. It never posts, sends invoices or collects money.
      </p>
      <Button variant="outline" disabled={busy} onClick={() => void reload()}>
        Reload automation status
      </Button>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!data ? (
        <p role="status">
          {error
            ? "Manual recurring generation remains available. Reload automation to retry."
            : "Loading automatic draft policy…"}
        </p>
      ) : (
        <>
          <p>
            <b>
              {data.settings?.enabled
                ? "Automatic drafts enabled"
                : "Automatic drafts paused"}
            </b>{" "}
            · {data.due_schedules} due schedule(s) ·{" "}
            {data.settings?.generated ?? 0} automatically generated draft(s)
          </p>
          <p>
            Last check:{" "}
            {data.settings?.last_run_at
              ? new Date(data.settings.last_run_at).toLocaleString()
              : "Not run"}{" "}
            ·{" "}
            {data.settings?.last_status ??
              "No administrator activation recorded"}
          </p>
          {!data.available && (
            <p role="status">
              Automatic scheduling is unavailable. Use manual recurring
              generation until an administrator resolves the scheduler setup.
            </p>
          )}
          <form className="planning-editor" onSubmit={save}>
            <fieldset disabled={busy}>
              <div className="ops-form-grid">
                <label>
                  Automatic draft policy
                  <select
                    value={enabled}
                    onChange={(e) => setEnabled(e.target.value)}
                  >
                    <option value="false">Paused — generate manually</option>
                    <option value="true" disabled={!data.available}>
                      Enabled — generate drafts only
                    </option>
                  </select>
                </label>
                <label>
                  Maximum drafts per company check
                  <select
                    value={limit}
                    onChange={(e) => setLimit(e.target.value)}
                  >
                    {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label>
                Administrator policy reason
                <textarea
                  name="reason"
                  required
                  minLength={3}
                  maxLength={400}
                />
              </label>
              <label className="sales-check">
                <input type="checkbox" required /> I reviewed all active
                recurring schedules, including later staff edits/new schedules,
                and authorize this draft-only policy under my current
                administrator access.
              </label>
              <p>
                Access removal, an inactive/banned owner, production environment
                or generation error pauses automation. Review the status and
                pending drafts; this is not a delivery guarantee. Recovered
                company exports always restore automation paused.
              </p>
              <Button
                type="submit"
                disabled={enabled === "true" && !data.available}
              >
                Save automatic draft policy
              </Button>
            </fieldset>
          </form>
        </>
      )}
    </section>
  );
}
