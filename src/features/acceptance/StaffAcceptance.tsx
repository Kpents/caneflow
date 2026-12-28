import { useEffect, useRef, useState, type FormEvent } from "react";
import { NavLink } from "react-router-dom";
import { Button } from "../../components/ui/button";
import { csvText } from "../../lib/csv";
import type { CompanyAccess } from "../accounting/api";
import {
  currentBuild,
  latestResult,
  type AcceptanceState,
  type AcceptanceCase,
  type AcceptanceIssue,
  type AcceptanceConnection,
} from "./api";
import "../operations/operations.css";
const today = () => new Date().toISOString().slice(0, 10);
function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
export default function StaffAcceptance({
  connection,
  company,
}: {
  connection: AcceptanceConnection;
  company: CompanyAccess;
}) {
  const [data, setData] = useState<AcceptanceState | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [creating, setCreating] = useState(false),
    [resultCase, setResultCase] = useState<AcceptanceCase | null>(null),
    [issueCase, setIssueCase] = useState<AcceptanceCase | null>(null),
    [resolving, setResolving] = useState<AcceptanceIssue | null>(null),
    [closing, setClosing] = useState(false),
    [outcome, setOutcome] = useState(""),
    [decision, setDecision] = useState(""),
    [deviceKind, setDeviceKind] = useState(""),
    [device, setDevice] = useState("");
  const keys = useRef(new Map<string, string>()),
    [editId, setEditId] = useState(() => crypto.randomUUID());
  const admin = company.role === "administrator",
    finance = admin || company.role === "accountant",
    build = currentBuild();
  useEffect(() => {
    let active = true;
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
  async function load(id: string | null = data?.run?.id ?? null) {
    setBusy(true);
    setError("");
    try {
      setData(await connection.read(id));
      setResultCase(null);
      setIssueCase(null);
      setResolving(null);
      setClosing(false);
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
    let committed = false,
      id: string | undefined;
    try {
      id = await connection.command(keys.current.get(serialized)!, command);
      committed = true;
      setCreating(false);
      setResultCase(null);
      setIssueCase(null);
      setResolving(null);
      setClosing(false);
      setNotice(
        "Acceptance record saved. Business transactions and production posting settings were not changed.",
      );
      setData(
        await connection.read(
          command.action === "create" ? id : String(command.run_id),
        ),
      );
      keys.current.delete(serialized);
      return id;
    } catch (e) {
      if (committed) setData(null);
      setError(
        (committed
          ? "Saved, but refresh failed. Reload before continuing. "
          : "") + (e as Error).message,
      );
      return committed ? id : undefined;
    } finally {
      setBusy(false);
    }
  }
  function clearEditors() {
    setCreating(false);
    setResultCase(null);
    setIssueCase(null);
    setResolving(null);
    setClosing(false);
    setOutcome("");
    setDecision("");
    setEditId(crypto.randomUUID());
    setError("");
    setNotice("");
  }
  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget));
    await act({ action: "create", id: editId, ...f, build });
  }
  async function saveResult(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!resultCase || !data?.run) return;
    const f = Object.fromEntries(new FormData(e.currentTarget));
    await act({
      action: "result",
      id: editId,
      run_id: data.run.id,
      case_key: resultCase.key,
      ...f,
      outcome,
      device_kind: deviceKind,
      device,
      build,
      evidence_id: f.evidence_id || null,
    });
  }
  async function saveIssue(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!issueCase || !data?.run) return;
    const f = Object.fromEntries(new FormData(e.currentTarget));
    await act({
      action: "issue_open",
      id: editId,
      run_id: data.run.id,
      case_key: issueCase.key,
      ...f,
    });
  }
  async function resolve(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!resolving || !data?.run) return;
    await act({
      action: "issue_update",
      id: resolving.id,
      run_id: data.run.id,
      version: resolving.version,
      ...Object.fromEntries(new FormData(e.currentTarget)),
    });
  }
  async function close(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!data?.run) return;
    await act({
      action: "close",
      id: data.run.id,
      run_id: data.run.id,
      version: data.run.version,
      decision,
      ...Object.fromEntries(new FormData(e.currentTarget)),
    });
  }
  function exportGuide() {
    if (!data) return;
    const text = `# CaneFlow staff acceptance guide\n\nCompany: ${company.name}\nBuild: ${data.run?.build ?? build}\nTest window: ${data.run?.test_from ?? today()} onward\n\nUse approved development records and individual role accounts. Directory entries do not grant access. Invitations remain deferred. The tracker records human observations; it does not execute business transactions. Production posting stays locked.\n\nPlan a traced receipt → production → finished lot → invoice → receipt → statement cycle. FEFO may consume older stock first; select the actual linked sources rather than overriding stock rules. Use a separate approved transaction for correction testing.\n\nFor every case, record the observed result, source reference where required, actual desktop/mobile device and browser, and notes. Use failed/blocked when expectations are not met and open an issue. Retest after resolution; the latest attempt is decisive. Administrators may rehearse, but required-role results and current membership are mandatory for staff acceptance. At least one required-role pass on desktop and one on mobile is needed.\n\n${data.cases.map((c) => `## ${c.title}\nRole: ${c.role}\nOpen: workspace?view=${c.view}\nSteps: ${c.steps}\nExpected: ${c.expected}\n\n`).join("")}\nResolve blocker/major issues and explicitly review any remaining minor issues. Administrator acceptance closes this internal pilot record; it does not approve statutory accounting, full recovery or production launch. Do not include credentials, personal payroll records or unrelated sensitive data in notes.\n`;
    download(
      "caneflow-staff-acceptance-guide.md",
      text,
      "text/markdown;charset=utf-8",
    );
  }
  function exportResults() {
    if (!data) return;
    const rows = [
      [
        "Section",
        "Case / ID",
        "Result / status",
        "Role / severity",
        "Device",
        "Recorded / notes",
        "Evidence",
      ],
      [
        "Run",
        data.run?.title ?? "",
        data.run?.state ?? "",
        data.run?.build ?? "",
        "",
        data.run?.close_note ?? "",
        "",
      ],
      ...data.results.map((r) => [
        "Attempt",
        r.case_key + " #" + r.attempt,
        r.outcome,
        r.tester_role,
        r.device_kind + " · " + r.device,
        r.created_at + " · " + r.notes,
        JSON.stringify(r.evidence),
      ]),
      ...data.issues.map((i) => [
        "Issue",
        i.case_key + " · " + i.title,
        i.status,
        i.severity,
        "",
        i.detail + " · " + i.resolution,
        i.id,
      ]),
      ...(data.gate?.blockers ?? []).map((b) => [
        "Current gate",
        b,
        "",
        "",
        "",
        "",
        "",
      ]),
    ];
    download(
      "caneflow-acceptance-visible-results.csv",
      "\uFEFF" + rows.map((r) => r.map(csvText).join(",")).join("\r\n"),
      "text/csv;charset=utf-8",
    );
  }
  const run = data?.run,
    open = run?.state === "open",
    mismatch = !!run && run.build !== build,
    visible =
      data?.cases.filter((c) => finance || c.role === company.role) ?? [];
  return (
    <div className="operations">
      <div className="sales-title">
        <div>
          <p className="eyebrow">SOCANE · INTERNAL STAFF PILOT</p>
          <h1>Staff acceptance testing</h1>
          <p>
            {company.name} · {company.role} · current app build {build}
          </p>
        </div>
        <div className="sales-actions">
          <Button variant="outline" disabled={busy} onClick={() => void load()}>
            Reload acceptance
          </Button>
          {admin && (
            <Button
              disabled={busy || build === "unknown-build"}
              onClick={() => {
                clearEditors();
                setCreating(true);
              }}
            >
              Start acceptance run
            </Button>
          )}
        </div>
      </div>
      <div className="accounting-notice">
        <p>
          Record actual staff observations against approved development data.
          Passing automated tests, administrator rehearsals and populated
          checklists do not replace staff acceptance. This tracker never posts
          business transactions, grants access or unlocks production.
          Invitations remain deferred.
        </p>
      </div>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!data ? (
        <p role="status">
          {error ? "Reload acceptance to retry." : "Loading acceptance tests…"}
        </p>
      ) : (
        <>
          <section className="panel sales-panel">
            <div className="sales-actions">
              <Button variant="outline" onClick={exportGuide}>
                Download staff test guide
              </Button>
              <Button variant="outline" onClick={exportResults}>
                Export visible acceptance CSV
              </Button>
            </div>
            <p>
              Use individual accounts for administrator, accountant, sales,
              production and inventory. Administrator results for another role
              are rehearsals. Notes are reported observations, not automated
              proof. Keep passwords, tokens and private payroll details out of
              notes.
            </p>
            <div className="ops-form-grid">
              <label>
                Acceptance run
                <select
                  value={run?.id ?? ""}
                  disabled={busy}
                  onChange={(e) => void load(e.target.value || null)}
                >
                  <option value="">Choose a run</option>
                  {data.runs.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.title} · {r.state} · {r.build}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {!run && (
              <p>
                No acceptance runs recorded. An administrator can start a
                rehearsal or staff pilot when the approved data and accounts are
                available.
              </p>
            )}
            {run && (
              <>
                <h2>{run.title}</h2>
                <p>
                  {run.state.toUpperCase()} · checklist v1 · source records from{" "}
                  {run.test_from} · build {run.build}
                </p>
                {run.close_note && <p>Reviewer note: {run.close_note}</p>}
                {mismatch && (
                  <p role="alert">
                    The app build differs from this run. Start a new run for
                    this build before recording test results.
                  </p>
                )}
                {data.gate && (
                  <>
                    <p role="status">
                      {data.gate.covered} / {data.gate.total} current
                      required-role cases covered · {data.gate.open_major} open
                      blocker/major issues · {data.gate.open_minor} open minor
                      issues
                    </p>
                    <details>
                      <summary>Current acceptance checks</summary>
                      <ul>
                        {data.gate.blockers.map((b, i) => (
                          <li key={i}>{b}</li>
                        ))}
                      </ul>
                      {data.gate.ready && (
                        <p>
                          Current checks pass. Administrator review and explicit
                          closure are still required.
                        </p>
                      )}
                    </details>
                  </>
                )}
                {!open && (
                  <p>
                    This historical run is closed. Later source corrections can
                    change the current checks without rewriting the recorded
                    acceptance. Start a new run for retesting.
                  </p>
                )}
                {admin && open && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      clearEditors();
                      setClosing(true);
                    }}
                  >
                    Review and close run
                  </Button>
                )}
              </>
            )}
          </section>
          {creating && (
            <section className="panel sales-panel">
              <h2>New acceptance run</h2>
              <form className="planning-editor" onSubmit={create}>
                <fieldset disabled={busy}>
                  <div className="ops-form-grid">
                    <label>
                      Run title
                      <input
                        name="title"
                        required
                        minLength={3}
                        maxLength={150}
                      />
                    </label>
                    <label>
                      Source test window starts
                      <input
                        name="test_from"
                        type="date"
                        required
                        max={today()}
                        defaultValue={today()}
                      />
                    </label>
                    <label>
                      App build
                      <input readOnly value={build} />
                    </label>
                  </div>
                  <p>
                    Choose the reviewed transaction window. Use a cycle whose
                    actual FEFO trace links the received stock to production,
                    sale, payment and statement. No test data or accounts are
                    generated automatically.
                  </p>
                  <Button type="submit">Create acceptance run</Button>
                  <Button type="button" variant="ghost" onClick={clearEditors}>
                    Cancel acceptance editor
                  </Button>
                </fieldset>
              </form>
            </section>
          )}
          {resultCase && run && (
            <section className="panel sales-panel">
              <h2>Record result: {resultCase.title}</h2>
              <p>
                Required role: {resultCase.role}. Your recorded role:{" "}
                {company.role}
                {company.role !== resultCase.role
                  ? " · ADMINISTRATOR REHEARSAL"
                  : ""}
                .
              </p>
              <form className="planning-editor" onSubmit={saveResult}>
                <fieldset disabled={busy || !open || mismatch}>
                  <div className="ops-form-grid">
                    <label>
                      Observed outcome
                      <select
                        required
                        value={outcome}
                        onChange={(e) => setOutcome(e.target.value)}
                      >
                        <option value="">Choose observed result</option>
                        <option value="passed">Passed</option>
                        <option value="failed">Failed</option>
                        <option value="blocked">Blocked</option>
                      </select>
                    </label>
                    <label>
                      Device type
                      <select
                        required
                        value={deviceKind}
                        onChange={(e) => setDeviceKind(e.target.value)}
                      >
                        <option value="">Choose actual device</option>
                        <option value="desktop">Desktop / laptop</option>
                        <option value="mobile">Mobile / tablet</option>
                      </select>
                    </label>
                    <label>
                      Device and browser
                      <input
                        required
                        minLength={3}
                        maxLength={150}
                        value={device}
                        onChange={(e) => setDevice(e.target.value)}
                      />
                    </label>
                    {!["setup", "controls", "observation"].includes(
                      resultCase.kind,
                    ) && (
                      <label>
                        Linked source
                        <select
                          name="evidence_id"
                          required={outcome === "passed"}
                        >
                          <option value="">Choose actual source record</option>
                          {data.sources[resultCase.key]?.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                  <label>
                    Actual observations and evidence notes
                    <textarea
                      name="notes"
                      required
                      minLength={20}
                      maxLength={2000}
                    />
                  </label>
                  <p>{resultCase.expected}</p>
                  <p>
                    The server records your authenticated identity and current
                    role, rechecks linked records and appends a new attempt. It
                    does not overwrite an earlier result.
                  </p>
                  <div className="sales-actions">
                    <Button type="submit">Save observed result</Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={clearEditors}
                    >
                      Cancel acceptance editor
                    </Button>
                  </div>
                </fieldset>
              </form>
            </section>
          )}
          {issueCase && run && (
            <section className="panel sales-panel">
              <h2>Report issue: {issueCase.title}</h2>
              <form className="planning-editor" onSubmit={saveIssue}>
                <fieldset disabled={busy || !open}>
                  <label>
                    Issue title
                    <input
                      name="title"
                      required
                      minLength={3}
                      maxLength={150}
                    />
                  </label>
                  <label>
                    Severity
                    <select name="severity" required>
                      <option value="major">Major — blocks acceptance</option>
                      <option value="blocker">
                        Blocker — prevents testing
                      </option>
                      <option value="minor">
                        Minor — needs explicit reviewer acknowledgement
                      </option>
                    </select>
                  </label>
                  <label>
                    Steps, expected and actual result
                    <textarea
                      name="detail"
                      required
                      minLength={10}
                      maxLength={2000}
                    />
                  </label>
                  <div className="sales-actions">
                    <Button type="submit">Save acceptance issue</Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={clearEditors}
                    >
                      Cancel acceptance editor
                    </Button>
                  </div>
                </fieldset>
              </form>
            </section>
          )}
          {resolving && run && (
            <section className="panel sales-panel">
              <h2>Review issue: {resolving.title}</h2>
              <form className="planning-editor" onSubmit={resolve}>
                <fieldset disabled={busy || !open}>
                  <label>
                    Issue status
                    <select
                      name="status"
                      defaultValue={
                        resolving.status === "open" ? "resolved" : "open"
                      }
                    >
                      <option value="resolved">Resolved</option>
                      <option value="open">Reopened / open</option>
                    </select>
                  </label>
                  <label>
                    Resolution or reopen evidence
                    <textarea
                      name="resolution"
                      required
                      minLength={10}
                      maxLength={2000}
                    />
                  </label>
                  <p>
                    Resolving an issue does not pass its test case. The
                    responsible worker must record a retest.
                  </p>
                  <Button type="submit">Save issue review</Button>
                  <Button type="button" variant="ghost" onClick={clearEditors}>
                    Cancel acceptance editor
                  </Button>
                </fieldset>
              </form>
            </section>
          )}
          {closing && run && (
            <section className="panel sales-panel">
              <h2>Close internal acceptance run</h2>
              <form className="planning-editor" onSubmit={close}>
                <fieldset disabled={busy || !open}>
                  <label>
                    Review decision
                    <select
                      required
                      value={decision}
                      onChange={(e) => setDecision(e.target.value)}
                    >
                      <option value="">Choose decision</option>
                      <option value="accepted">
                        Accept internal staff pilot
                      </option>
                      <option value="rejected">
                        Reject / retest in a new run
                      </option>
                    </select>
                  </label>
                  <label>
                    Reviewer conclusion
                    <textarea
                      name="notes"
                      required
                      minLength={20}
                      maxLength={2000}
                    />
                  </label>
                  <label>
                    Remaining minor issues acknowledgement
                    <textarea
                      name="minor_note"
                      required={
                        decision === "accepted" &&
                        (data.gate?.open_minor ?? 0) > 0
                      }
                      minLength={10}
                      maxLength={2000}
                    />
                  </label>
                  <label className="sales-check">
                    <input type="checkbox" required /> I reviewed staff-role
                    coverage, device evidence, linked sources, current controls
                    and unresolved issues.
                  </label>
                  <p>
                    Acceptance requires every latest case to pass in its actual
                    current role, a traced business cycle, desktop/mobile
                    coverage and no unresolved blocker/major issues. Closure is
                    immutable and never changes production posting approval.
                  </p>
                  <Button type="submit">Close acceptance run</Button>
                  <Button type="button" variant="ghost" onClick={clearEditors}>
                    Cancel acceptance editor
                  </Button>
                </fieldset>
              </form>
            </section>
          )}
          <section className="panel sales-panel">
            <h2>Role test cases</h2>
            {visible.map((c) => {
              const latest = latestResult(data, c.key),
                canRecord = admin || company.role === c.role;
              return (
                <article className="accounting-notice" key={c.key}>
                  <div>
                    <h3>{c.title}</h3>
                    <p>
                      Required role: {c.role} ·{" "}
                      {latest
                        ? `Latest attempt ${latest.attempt}: ${latest.outcome} (${latest.tester_role}${latest.tester_role !== c.role ? " · rehearsal" : ""})`
                        : "Not tested"}
                    </p>
                    <p>{c.steps}</p>
                    <p>
                      <b>Expected:</b> {c.expected}
                    </p>
                    <div className="sales-actions">
                      <NavLink to={"/workspace?view=" + c.view}>
                        Open workflow
                      </NavLink>
                      {canRecord && (
                        <Button
                          variant="outline"
                          disabled={busy || !open || mismatch}
                          onClick={() => {
                            clearEditors();
                            setResultCase(c);
                          }}
                        >
                          {company.role === c.role ? "Record" : "Rehearse"}{" "}
                          {c.title}
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        disabled={busy || !open}
                        onClick={() => {
                          clearEditors();
                          setIssueCase(c);
                        }}
                      >
                        Report issue for {c.title}
                      </Button>
                    </div>
                    {latest && (
                      <details>
                        <summary>Latest observations for {c.title}</summary>
                        <p>{latest.notes}</p>
                        <p>
                          {latest.device_kind} · {latest.device} ·{" "}
                          {latest.created_at} · tester {latest.tester_id}
                        </p>
                        <pre
                          style={{
                            whiteSpace: "pre-wrap",
                            overflowWrap: "anywhere",
                            maxWidth: 600,
                          }}
                        >
                          {JSON.stringify(latest.evidence, null, 2)}
                        </pre>
                      </details>
                    )}
                  </div>
                </article>
              );
            })}
          </section>
          <section className="panel sales-panel">
            <h2>Acceptance issues</h2>
            {data.issues.map((i) => (
              <article className="accounting-notice" key={i.id}>
                <div>
                  <h3>
                    {i.title} · {i.severity} · {i.status}
                  </h3>
                  <p>
                    {i.case_key} · {i.detail}
                  </p>
                  <p>{i.resolution}</p>
                  {finance && (
                    <Button
                      variant="outline"
                      disabled={busy || !open}
                      onClick={() => {
                        clearEditors();
                        setResolving(i);
                      }}
                    >
                      Review {i.title}
                    </Button>
                  )}
                </div>
              </article>
            ))}
            {data.issues.length === 0 && (
              <p>No issues reported for the visible cases.</p>
            )}
          </section>
          <section className="panel sales-panel">
            <h2>Recorded attempts</h2>
            <p>
              History is append-only. Your view contains permitted role cases;
              finance reviewers can see the full run.
            </p>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Case / attempt</th>
                    <th>Result / role</th>
                    <th>Device</th>
                    <th>Recorded</th>
                  </tr>
                </thead>
                <tbody>
                  {data.results.map((r) => (
                    <tr key={r.id}>
                      <td>
                        {r.case_key} · {r.attempt}
                      </td>
                      <td>
                        {r.outcome} · {r.tester_role}
                      </td>
                      <td>
                        {r.device_kind} · {r.device}
                      </td>
                      <td>{r.created_at}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
