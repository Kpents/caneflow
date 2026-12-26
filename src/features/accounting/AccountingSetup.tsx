import { useState, type FormEvent } from "react";
import { Plus } from "lucide-react";
import { Button } from "../../components/ui/button";
import type { AccountingConnection } from "./api";
import type { AccountType } from "./ledger";
export function AccountingSetup({
  connection,
  view,
  onSaved,
}: {
  connection: AccountingConnection;
  view: string;
  onSaved: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const isAccount = view === "Chart of accounts";
  if (!isAccount && view !== "Fiscal periods") return null;
  if (!isAccount && connection.company.role !== "administrator") return null;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      if (isAccount)
        await connection.addAccount(
          String(form.get("code")),
          String(form.get("name")),
          String(form.get("kind")) as AccountType,
        );
      else
        await connection.addPeriod(
          String(form.get("name")),
          String(form.get("start")),
          String(form.get("end")),
        );
      await onSaved();
      setOpen(false);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "The action could not be completed.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="accounting-setup">
      <Button
        variant="outline"
        onClick={() => {
          setOpen(!open);
          setError("");
        }}
        disabled={busy}
      >
        <Plus size={14} />
        {isAccount ? "Add account" : "New fiscal period"}
      </Button>
      {open && (
        <form onSubmit={submit}>
          <h3>
            {isAccount ? "Add company account" : "Create an open fiscal period"}
          </h3>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <fieldset disabled={busy}>
            <label>
              Name
              <input name="name" maxLength={150} required />
            </label>
            {isAccount ? (
              <>
                <label>
                  Account code
                  <input
                    name="code"
                    pattern="[0-9]{4,8}"
                    maxLength={8}
                    required
                  />
                </label>
                <label>
                  Account type
                  <select name="kind">
                    {["Asset", "Liability", "Equity", "Revenue", "Expense"].map(
                      (kind) => (
                        <option key={kind}>{kind}</option>
                      ),
                    )}
                  </select>
                </label>
              </>
            ) : (
              <>
                <label>
                  Start date
                  <input name="start" type="date" required />
                </label>
                <label>
                  End date
                  <input name="end" type="date" required />
                </label>
              </>
            )}
            <Button type="submit">
              {busy ? "Saving…" : isAccount ? "Save account" : "Create period"}
            </Button>
          </fieldset>
        </form>
      )}
    </div>
  );
}
