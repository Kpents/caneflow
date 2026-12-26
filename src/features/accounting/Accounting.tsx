import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  BookOpen,
  Plus,
  Search,
  Download,
  ArrowRight,
  ShieldCheck,
  LockKeyhole,
  LockKeyholeOpen,
  RotateCcw,
  X,
  Check,
  Trash2,
} from "lucide-react";
import { Button } from "../../components/ui/button";
import type { AccountingConnection } from "./api";
import { AccountingSetup } from "./AccountingSetup";
import { csvText } from "../../lib/csv";
import {
  createDemoLedger,
  decimal,
  exactMoney,
  postDemo,
  reverseDemo,
  setPeriodLock,
  totals,
  trialBalance,
  units,
  type JournalDraft,
  type JournalLine,
  type Journal,
} from "./ledger";

type Tab =
  | "Chart of accounts"
  | "Journals"
  | "General ledger"
  | "Trial balance"
  | "Fiscal periods"
  | "Audit trail";
const tabs: Tab[] = [
  "Chart of accounts",
  "Journals",
  "General ledger",
  "Trial balance",
  "Fiscal periods",
  "Audit trail",
];
const blankLine = (): JournalLine => ({
  accountId: "",
  debit: "0",
  credit: "0",
});
const newDraft = (): JournalDraft => ({
  key: crypto.randomUUID(),
  reference: "",
  date: "2026-12-24",
  description: "",
  lines: [blankLine(), blankLine()],
});

export default function Accounting({
  connection,
}: {
  connection?: AccountingConnection;
}) {
  const [state, setState] = useState(() =>
    connection
      ? { accounts: [], journals: [], periods: [], audit: [] }
      : createDemoLedger(),
  );
  const [loading, setLoading] = useState(!!connection);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const today = connection
    ? new Date().toISOString().slice(0, 10)
    : "2026-12-24";
  useEffect(() => {
    if (!connection) return;
    let active = true;
    setLoading(true);
    setLoadError("");
    connection
      .read()
      .then((snapshot) => {
        if (active) {
          setState(snapshot);
          setAccountId(snapshot.accounts[0]?.id ?? "");
          setLoading(false);
        }
      })
      .catch((e) => {
        if (active) {
          setLoadError(
            e instanceof Error ? e.message : "Could not load accounting.",
          );
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [connection]);
  const [tab, setTab] = useState<Tab>("Chart of accounts");
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("All types");
  const [accountId, setAccountId] = useState("1010");
  const [draft, setDraft] = useState<JournalDraft | null>(null);
  const [selected, setSelected] = useState<Journal | null>(null);
  const [reverse, setReverse] = useState<Journal | null>(null);
  const [reversalKey, setReversalKey] = useState(() => crypto.randomUUID());
  const refreshSequence = useRef(0);
  const [reason, setReason] = useState("");
  const [reversalDate, setReversalDate] = useState(today);
  const [periodAction, setPeriodAction] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [range, setRange] = useState({
    from: today.slice(0, 7) + "-01",
    to: connection ? today : "2026-12-31",
  });
  const currentPeriod = state.periods.find(
    (p) => p.start <= today && p.end >= today,
  );
  const canReopen = !connection || connection.company.role === "administrator";
  const balances = useMemo(
    () => trialBalance(state, undefined, range.to),
    [state, range],
  );
  const accounts = state.accounts.filter(
    (a) =>
      (kind === "All types" || a.type === kind) &&
      `${a.code} ${a.name}`.toLowerCase().includes(search.toLowerCase()),
  );
  const journals = state.journals
    .filter(
      (j) =>
        j.date >= range.from &&
        j.date <= range.to &&
        `${j.reference} ${j.description}`
          .toLowerCase()
          .includes(search.toLowerCase()),
    )
    .slice()
    .reverse();
  const totalDebit = balances.reduce((s, a) => s + a.debitBalance, 0n),
    totalCredit = balances.reduce((s, a) => s + a.creditBalance, 0n);
  const ledger = useMemo(() => {
    let running = 0n;
    return state.journals
      .filter((j) => j.date <= range.to)
      .slice()
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) || a.postedAt.localeCompare(b.postedAt),
      )
      .flatMap((j) =>
        j.lines
          .filter((l) => l.accountId === accountId)
          .map((l, i) => {
            running += units(l.debit) - units(l.credit);
            return {
              ...l,
              id: `${j.id}-${i}`,
              reference: j.reference,
              date: j.date,
              description: j.description,
              running,
            };
          }),
      );
  }, [state, range.to, accountId]);
  const opening =
    ledger.filter((l) => l.date < range.from).at(-1)?.running ?? 0n;
  const visibleLedger = ledger.filter((l) => l.date >= range.from);
  async function attempt(action: () => void | Promise<void>) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not complete the action.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function refreshRecords() {
    if (!connection) return;
    const request = ++refreshSequence.current;
    const snapshot = await connection.read();
    if (request === refreshSequence.current) setState(snapshot);
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    void attempt(async () => {
      if (!draft) return;
      if (connection) {
        await connection.post(draft);
        await refreshRecords();
      } else setState(postDemo(state, draft));
      setMessage(
        connection
          ? `Saved ${draft.reference} to the development ledger.`
          : `Posted ${draft.reference} in the synthetic sandbox.`,
      );
      setDraft(null);
      setTab("Journals");
    });
  }
  function editLine(index: number, key: keyof JournalLine, value: string) {
    if (!draft) return;
    setDraft({
      ...draft,
      lines: draft.lines.map((l, i) =>
        i === index ? { ...l, [key]: value } : l,
      ),
    });
  }
  function closeDialog() {
    if (busy) return;
    dismissDialog();
  }
  function dismissDialog() {
    setDraft(null);
    setSelected(null);
    setReverse(null);
    setPeriodAction(null);
    setReason("");
    setError("");
  }
  function exportTrial() {
    const csv =
      "Code,Account,Type,Debit balance GHS,Credit balance GHS\n" +
      balances
        .map((a) =>
          [
            a.code,
            csvText(a.name),
            a.type,
            decimal(a.debitBalance),
            decimal(a.creditBalance),
          ].join(","),
        )
        .join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = connection
      ? "caneflow-development-trial-balance.csv"
      : "caneflow-synthetic-trial-balance.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMessage(
      connection
        ? "Exported the saved development trial balance."
        : "Exported the synthetic trial balance for the selected date range.",
    );
  }
  let draftTotals = { debit: 0n, credit: 0n };
  let validAmounts = true;
  try {
    if (draft) draftTotals = totals(draft.lines);
  } catch {
    validAmounts = false;
  }
  const dialog = !!(draft || selected || reverse || periodAction);
  if (loading)
    return (
      <section className="panel planned" role="status">
        Loading saved accounting records…
      </section>
    );
  if (loadError)
    return (
      <section className="panel planned">
        <h1>Accounting unavailable</h1>
        <p role="alert">{loadError}</p>
        <p>
          Use Refresh access to reconnect. No cached business records are shown.
        </p>
      </section>
    );
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">THE FOUNDATION OF YOUR FINANCES</p>
          <h1>Accounting</h1>
          <p>Every entry balanced. Every change traceable.</p>
        </div>
        <Button
          onClick={() => {
            setDraft({ ...newDraft(), date: today });
            setError("");
          }}
        >
          <Plus size={16} />
          {connection ? "New journal" : "New demo journal"}
        </Button>
      </div>
      <div className="accounting-notice">
        <ShieldCheck size={19} />
        <div>
          <b>
            {connection ? "Saved development ledger" : "Accounting sandbox"}
          </b>
          <p>
            {connection ? (
              "Changes are saved to your selected company in Supabase. Development data only; do not enter real business records."
            ) : (
              <>
                Exact decimal amounts and balanced entries. Synthetic records
                only; changes stay in memory and reset when you leave this page.
                No company data is posted.
              </>
            )}
          </p>
        </div>
        <span>PHASE 2</span>
      </div>
      {message && (
        <div className="notice" role="status">
          {message}
          <button aria-label="Dismiss message" onClick={() => setMessage("")}>
            <X size={16} />
          </button>
        </div>
      )}
      <div className="accounting-summary">
        <div>
          <span>Chart of accounts</span>
          <b>
            {state.accounts.length}
            <small>
              {connection ? " company accounts" : " starter accounts"}
            </small>
          </b>
        </div>
        <div>
          <span>Posted journals</span>
          <b>
            {state.journals.length}
            <small>
              {connection ? " saved entries" : " synthetic entries"}
            </small>
          </b>
        </div>
        <div>
          <span>Trial balance difference</span>
          <b className="balanced-text">
            {exactMoney(totalDebit - totalCredit)}
          </b>
        </div>
        <div>
          <span>Current period</span>
          <b>
            {currentPeriod?.locked ? (
              <>
                <LockKeyhole size={15} /> Locked
              </>
            ) : (
              <>
                <LockKeyholeOpen size={15} />{" "}
                {currentPeriod ? "Open" : "Not configured"}
              </>
            )}
            <small>{currentPeriod ? " " + currentPeriod.name : ""}</small>
          </b>
        </div>
      </div>
      <div
        className="accounting-tabs"
        role="tablist"
        aria-label="Accounting views"
      >
        {tabs.map((t) => (
          <button
            id={`tab-${tabs.indexOf(t)}`}
            role="tab"
            aria-selected={tab === t}
            aria-controls="accounting-panel"
            tabIndex={tab === t ? 0 : -1}
            key={t}
            onKeyDown={(event) => {
              const index = tabs.indexOf(t);
              const target =
                event.key === "ArrowRight"
                  ? (index + 1) % tabs.length
                  : event.key === "ArrowLeft"
                    ? (index + tabs.length - 1) % tabs.length
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? tabs.length - 1
                        : -1;
              if (target >= 0) {
                event.preventDefault();
                setTab(tabs[target]);
                setSearch("");
                document.getElementById(`tab-${target}`)?.focus();
              }
            }}
            onClick={() => {
              setTab(t);
              setSearch("");
            }}
          >
            {t}
          </button>
        ))}
      </div>
      <section
        className="panel accounting-panel"
        id="accounting-panel"
        role="tabpanel"
        aria-labelledby={`tab-${tabs.indexOf(tab)}`}
      >
        {connection && (
          <AccountingSetup
            key={tab}
            connection={connection}
            view={tab}
            onSaved={refreshRecords}
          />
        )}
        <div className="panel-heading">
          <div>
            <h2>{tab}</h2>
            <p>
              {tab === "Chart of accounts"
                ? "Proposed SoCane chart · accountant review required"
                : tab === "Fiscal periods"
                  ? connection
                    ? "Server-enforced posting controls · administrator approval to reopen"
                    : "Posting controls · demo administrator permissions"
                  : tab === "Audit trail"
                    ? connection
                      ? "Latest 200 saved audit events"
                      : "Append-only history of this sandbox session"
                    : connection
                      ? "Derived from saved posted journals · GHS, 4 decimal places"
                      : "Derived from posted sandbox journals · GHS, 4 decimal places"}
            </p>
          </div>
          {tab === "Trial balance" && (
            <Button variant="outline" onClick={exportTrial}>
              <Download size={15} />
              Export CSV
            </Button>
          )}
        </div>
        <div className="accounting-toolbar">
          {["Chart of accounts", "Journals"].includes(tab) && (
            <label className="search">
              <Search size={16} />
              <input
                aria-label={`Search ${tab.toLowerCase()}`}
                placeholder={
                  tab === "Chart of accounts"
                    ? "Search code or account…"
                    : "Search reference or description…"
                }
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
          )}
          {tab === "Chart of accounts" && (
            <select
              aria-label="Account type"
              value={kind}
              onChange={(e) => setKind(e.target.value)}
            >
              {[
                "All types",
                "Asset",
                "Liability",
                "Equity",
                "Revenue",
                "Expense",
              ].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          )}
          {tab === "General ledger" && (
            <select
              aria-label="Ledger account"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
            >
              {state.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} · {a.name}
                </option>
              ))}
            </select>
          )}
          {["General ledger", "Trial balance", "Journals"].includes(tab) && (
            <div className="date-inputs">
              {tab !== "Trial balance" && (
                <label>
                  From
                  <input
                    type="date"
                    aria-label="From date"
                    value={range.from}
                    max={range.to}
                    onChange={(e) => {
                      if (e.target.value && e.target.value <= range.to)
                        setRange({ ...range, from: e.target.value });
                    }}
                  />
                </label>
              )}
              <label>
                {tab === "Trial balance" ? "As of" : "To"}
                <input
                  type="date"
                  aria-label="To date"
                  min={tab === "Trial balance" ? undefined : range.from}
                  value={range.to}
                  onChange={(e) => {
                    if (
                      e.target.value &&
                      (tab === "Trial balance" || e.target.value >= range.from)
                    )
                      setRange({
                        from:
                          e.target.value < range.from
                            ? e.target.value
                            : range.from,
                        to: e.target.value,
                      });
                  }}
                />
              </label>
            </div>
          )}
        </div>
        <div className="table-scroll">
          {tab === "Chart of accounts" && (
            <table className="accounting-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Account</th>
                  <th>Type</th>
                  <th>Normal balance</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a.id}>
                    <td className="account-code">{a.code}</td>
                    <td>
                      <b>{a.name}</b>
                    </td>
                    <td>
                      <span className={`account-type ${a.type.toLowerCase()}`}>
                        {a.type}
                      </span>
                    </td>
                    <td>
                      {["Asset", "Expense"].includes(a.type)
                        ? "Debit"
                        : "Credit"}
                    </td>
                    <td>
                      <span className="badge">Active</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {tab === "Journals" && (
            <table className="accounting-table">
              <thead>
                <tr>
                  <th>Reference</th>
                  <th>Posting date</th>
                  <th>Description</th>
                  <th className="amount">Total debits</th>
                  <th>Status</th>
                  <th>
                    <span className="sr-only">View</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {journals.map((j) => (
                  <tr key={j.id}>
                    <td>
                      <button
                        className="journal-link"
                        onClick={() => setSelected(j)}
                      >
                        {j.reference}
                      </button>
                    </td>
                    <td>{j.date}</td>
                    <td className="description-cell">{j.description}</td>
                    <td className="amount">
                      {exactMoney(totals(j.lines).debit)}
                    </td>
                    <td>
                      <span className="badge">
                        {j.reversalOf
                          ? "Reversal"
                          : state.journals.some((r) => r.reversalOf === j.id)
                            ? "Reversed"
                            : "Posted"}
                      </span>
                    </td>
                    <td>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`View ${j.reference}`}
                        onClick={() => setSelected(j)}
                      >
                        <ArrowRight size={16} />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {tab === "General ledger" && (
            <table className="accounting-table">
              <thead>
                <tr>
                  <th>Date / reference</th>
                  <th>Description</th>
                  <th className="amount">Debit</th>
                  <th className="amount">Credit</th>
                  <th className="amount">Running balance (Dr − Cr)</th>
                </tr>
              </thead>
              <tbody>
                <tr className="opening-row">
                  <td colSpan={4}>Opening balance before {range.from}</td>
                  <td className="amount">{exactMoney(opening)}</td>
                </tr>
                {visibleLedger.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <b>{l.reference}</b>
                      <small>{l.date}</small>
                    </td>
                    <td className="description-cell">{l.description}</td>
                    <td className="amount">{exactMoney(units(l.debit))}</td>
                    <td className="amount">{exactMoney(units(l.credit))}</td>
                    <td className="amount">
                      <b>{exactMoney(l.running)}</b>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {tab === "Trial balance" && (
            <table className="accounting-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Account</th>
                  <th className="amount">Debit balance</th>
                  <th className="amount">Credit balance</th>
                </tr>
              </thead>
              <tbody>
                {balances
                  .filter((a) => a.debit !== 0n || a.credit !== 0n)
                  .map((a) => (
                    <tr key={a.id}>
                      <td className="account-code">{a.code}</td>
                      <td>
                        <b>{a.name}</b>
                      </td>
                      <td className="amount">{exactMoney(a.debitBalance)}</td>
                      <td className="amount">{exactMoney(a.creditBalance)}</td>
                    </tr>
                  ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={2}>
                    <Check size={14} /> Balanced totals
                  </td>
                  <td className="amount">{exactMoney(totalDebit)}</td>
                  <td className="amount">{exactMoney(totalCredit)}</td>
                </tr>
              </tfoot>
            </table>
          )}
          {tab === "Fiscal periods" && (
            <table className="accounting-table">
              <thead>
                <tr>
                  <th>Period</th>
                  <th>Start</th>
                  <th>End</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {state.periods.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <b>{p.name}</b>
                    </td>
                    <td>{p.start}</td>
                    <td>{p.end}</td>
                    <td>
                      <span className={`badge ${p.locked ? "pending" : ""}`}>
                        {p.locked ? "Locked" : "Open"}
                      </span>
                    </td>
                    <td>
                      <Button
                        variant="outline"
                        disabled={busy || (p.locked && !canReopen)}
                        onClick={() => {
                          setPeriodAction(p.id);
                          setReason("");
                          setError("");
                        }}
                      >
                        {p.locked ? (
                          <LockKeyholeOpen size={14} />
                        ) : (
                          <LockKeyhole size={14} />
                        )}{" "}
                        {p.locked ? "Reopen" : "Lock"} period
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {tab === "Audit trail" && (
            <table className="accounting-table">
              <thead>
                <tr>
                  <th>Time (UTC)</th>
                  <th>Event</th>
                  <th>Details</th>
                  <th>Actor</th>
                </tr>
              </thead>
              <tbody>
                {state.audit
                  .slice()
                  .reverse()
                  .map((a) => (
                    <tr key={a.id}>
                      <td>{a.at.replace("T", " ").slice(0, 19)}</td>
                      <td>
                        <b>{a.action}</b>
                      </td>
                      <td className="description-cell">{a.detail}</td>
                      <td>
                        {a.actor
                          ? `User ${a.actor.slice(0, 8)}`
                          : "Demo administrator"}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </div>
        {((tab === "Chart of accounts" && !accounts.length) ||
          (tab === "Journals" && !journals.length)) && (
          <p className="empty">No results for the selected filters.</p>
        )}
        <p className="footnote accounting-footnote">
          <BookOpen size={13} />{" "}
          {tab === "Trial balance"
            ? connection
              ? "Cumulative balances from all saved postings through the selected date."
              : "Cumulative balances as of the selected date, including all earlier posted sandbox entries."
            : connection
              ? "No tax calculation or statutory rates are configured. Development records only."
              : "Starter accounts and entries are illustrative. No tax rates, opening company balances or live financial statements are configured."}
        </p>
      </section>
      {dialog && (
        <div
          className="dialog-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeDialog();
          }}
        >
          <AccountingDialog
            onClose={closeDialog}
            title={
              draft
                ? connection
                  ? "New journal"
                  : "New demo journal"
                : selected
                  ? selected.reference
                  : reverse
                    ? "Reverse a posted journal"
                    : "Change fiscal period"
            }
          >
            <p className="dialog-demo">
              {connection
                ? "DEVELOPMENT WORKSPACE · SAVED RECORDS"
                : "SYNTHETIC SANDBOX · NOT A LIVE POSTING"}
            </p>
            <fieldset disabled={busy}>
              {error && (
                <p className="form-error" role="alert">
                  {error}
                </p>
              )}
              {draft && (
                <form onSubmit={submit} className="journal-form">
                  <div className="form-columns">
                    <label>
                      Reference
                      <input
                        name="reference"
                        autoFocus
                        maxLength={80}
                        required
                        value={draft.reference}
                        onChange={(e) =>
                          setDraft({ ...draft, reference: e.target.value })
                        }
                        placeholder="DEMO-JRN-005"
                      />
                    </label>
                    <label>
                      Posting date
                      <input
                        type="date"
                        name="posting-date"
                        required
                        value={draft.date}
                        onChange={(e) =>
                          setDraft({ ...draft, date: e.target.value })
                        }
                      />
                    </label>
                  </div>
                  <label>
                    Description
                    <input
                      name="description"
                      maxLength={500}
                      required
                      value={draft.description}
                      onChange={(e) =>
                        setDraft({ ...draft, description: e.target.value })
                      }
                      placeholder="Describe this synthetic entry"
                    />
                  </label>
                  <div className="journal-lines">
                    {draft.lines.map((l, i) => (
                      <div className="journal-line" key={i}>
                        <label>
                          Account {i + 1}
                          <select
                            required
                            aria-label={`Account ${i + 1}`}
                            value={l.accountId}
                            onChange={(e) =>
                              editLine(i, "accountId", e.target.value)
                            }
                          >
                            <option value="">Select account</option>
                            {state.accounts
                              .filter((a) => a.active)
                              .map((a) => (
                                <option key={a.id} value={a.id}>
                                  {a.code} · {a.name}
                                </option>
                              ))}
                          </select>
                        </label>
                        <label>
                          Debit
                          <input
                            aria-label={`Debit ${i + 1}`}
                            inputMode="decimal"
                            value={l.debit}
                            onChange={(e) =>
                              editLine(i, "debit", e.target.value)
                            }
                          />
                        </label>
                        <label>
                          Credit
                          <input
                            aria-label={`Credit ${i + 1}`}
                            inputMode="decimal"
                            value={l.credit}
                            onChange={(e) =>
                              editLine(i, "credit", e.target.value)
                            }
                          />
                        </label>
                        <Button
                          variant="ghost"
                          size="icon"
                          type="button"
                          disabled={draft.lines.length <= 2}
                          aria-label={`Remove line ${i + 1}`}
                          onClick={() =>
                            setDraft({
                              ...draft,
                              lines: draft.lines.filter((_, n) => n !== i),
                            })
                          }
                        >
                          <Trash2 size={15} />
                        </Button>
                      </div>
                    ))}
                  </div>
                  <div className="journal-total">
                    <Button
                      variant="outline"
                      type="button"
                      disabled={draft.lines.length >= 100}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          lines: [...draft.lines, blankLine()],
                        })
                      }
                    >
                      <Plus size={14} />
                      Add line
                    </Button>
                    <div>
                      <span>
                        Debits{" "}
                        <b>
                          {validAmounts
                            ? exactMoney(draftTotals.debit)
                            : "Invalid amount"}
                        </b>
                      </span>
                      <span>
                        Credits{" "}
                        <b>
                          {validAmounts
                            ? exactMoney(draftTotals.credit)
                            : "Invalid amount"}
                        </b>
                      </span>
                      <strong
                        className={
                          validAmounts &&
                          draftTotals.debit === draftTotals.credit
                            ? "balanced-text"
                            : "unbalanced-text"
                        }
                      >
                        {validAmounts
                          ? `Difference: ${exactMoney(draftTotals.debit - draftTotals.credit)}`
                          : "Use decimal amounts only"}
                      </strong>
                    </div>
                  </div>
                  <p className="muted">
                    Amounts accept up to 4 decimal places. Posted entries cannot
                    be edited; corrections use a linked reversal.
                  </p>
                  <div className="dialog-actions">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={closeDialog}
                    >
                      Cancel
                    </Button>
                    <Button type="submit">
                      {busy
                        ? "Saving…"
                        : connection
                          ? "Post journal"
                          : "Post demo journal"}
                    </Button>
                  </div>
                </form>
              )}
              {selected && (
                <>
                  <p className="selected-description">{selected.description}</p>
                  <div className="journal-meta">
                    <span>
                      Posting date <b>{selected.date}</b>
                    </span>
                    <span>
                      Status{" "}
                      <b>
                        {selected.reversalOf
                          ? "Reversal"
                          : state.journals.some(
                                (j) => j.reversalOf === selected.id,
                              )
                            ? "Reversed"
                            : "Posted"}
                      </b>
                    </span>
                  </div>
                  <div className="table-scroll">
                    <table className="accounting-table">
                      <thead>
                        <tr>
                          <th>Account</th>
                          <th className="amount">Debit</th>
                          <th className="amount">Credit</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selected.lines.map((l, i) => (
                          <tr key={i}>
                            <td>
                              {
                                state.accounts.find((a) => a.id === l.accountId)
                                  ?.name
                              }
                            </td>
                            <td className="amount">
                              {exactMoney(units(l.debit))}
                            </td>
                            <td className="amount">
                              {exactMoney(units(l.credit))}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="footnote">
                    Immutable entry · linked reversals preserve the original
                    history.
                  </p>
                  <div className="dialog-actions">
                    <Button variant="outline" onClick={closeDialog}>
                      Close
                    </Button>
                    {!selected.reversalOf &&
                      !state.journals.some(
                        (j) => j.reversalOf === selected.id,
                      ) && (
                        <Button
                          onClick={() => {
                            setReverse(selected);
                            setReversalKey(crypto.randomUUID());
                            setSelected(null);
                            setReason("");
                          }}
                        >
                          <RotateCcw size={15} />
                          Reverse journal
                        </Button>
                      )}
                  </div>
                </>
              )}
              {reverse && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void attempt(async () => {
                      if (connection) {
                        await connection.reverse(
                          reverse.id,
                          reversalKey,
                          reversalDate,
                          reason,
                        );
                        await refreshRecords();
                      } else
                        setState(
                          reverseDemo(
                            state,
                            reverse.id,
                            reversalKey,
                            reversalDate,
                            reason,
                          ),
                        );
                      setMessage(
                        `Created a linked reversal for ${reverse.reference}. The original entry is preserved.`,
                      );
                      dismissDialog();
                    });
                  }}
                >
                  <p>
                    Reverse <b>{reverse.reference}</b> with an equal and
                    opposite entry in an open period.
                  </p>
                  <label>
                    Reversal posting date
                    <input
                      type="date"
                      value={reversalDate}
                      required
                      onChange={(e) => setReversalDate(e.target.value)}
                    />
                  </label>
                  <label>
                    Reason
                    <input
                      maxLength={400}
                      value={reason}
                      required
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="Why is this correction needed?"
                    />
                  </label>
                  <div className="dialog-actions">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={closeDialog}
                    >
                      Cancel
                    </Button>
                    <Button type="submit">
                      {busy
                        ? "Saving…"
                        : connection
                          ? "Create reversal"
                          : "Create demo reversal"}
                    </Button>
                  </div>
                </form>
              )}
              {periodAction && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void attempt(async () => {
                      const period = state.periods.find(
                        (p) => p.id === periodAction,
                      )!;
                      if (connection) {
                        await connection.lock(
                          period.id,
                          !period.locked,
                          reason,
                        );
                        await refreshRecords();
                      } else
                        setState(
                          setPeriodLock(
                            state,
                            period.id,
                            !period.locked,
                            reason,
                          ),
                        );
                      setMessage(
                        `${period.name} ${period.locked ? "reopened" : "locked"} ${connection ? "in the saved development ledger" : "in the sandbox"}. The reason was added to the audit trail.`,
                      );
                      dismissDialog();
                    });
                  }}
                >
                  <p>
                    {state.periods.find((p) => p.id === periodAction)?.locked
                      ? "Reopening permits new postings in this period. Live reopening requires administrator permission."
                      : "Locking blocks new journals and reversals dated in this period."}
                  </p>
                  <label>
                    Reason
                    <input
                      maxLength={500}
                      required
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </label>
                  <div className="dialog-actions">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={closeDialog}
                    >
                      Cancel
                    </Button>
                    <Button type="submit">Confirm period change</Button>
                  </div>
                </form>
              )}
            </fieldset>
          </AccountingDialog>
        </div>
      )}
    </>
  );
}

function AccountingDialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const root = ref.current!;
    const getFocusable = () =>
      Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not([disabled]),input,select,[tabindex="0"]',
        ),
      ).filter((el) => el.offsetParent !== null);
    (
      getFocusable().find((el) => el.tagName === "INPUT") ?? getFocusable()[0]
    )?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current();
      }
      if (e.key === "Tab") {
        const items = getFocusable();
        const first = items[0],
          last = items.at(-1);
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    root.addEventListener("keydown", key);
    return () => {
      document.body.style.overflow = oldOverflow;
      root.removeEventListener("keydown", key);
      previouslyFocused?.focus();
    };
  }, []);
  return (
    <div
      className="accounting-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="accounting-dialog-title"
      ref={ref}
    >
      <div className="dialog-heading">
        <h2 id="accounting-dialog-title">{title}</h2>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Close dialog"
          onClick={onClose}
        >
          <X size={18} />
        </Button>
      </div>
      {children}
    </div>
  );
}
