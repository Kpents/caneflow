import { useEffect, useState } from "react";
import { NavLink } from "react-router-dom";
import { Button } from "../../components/ui/button";
import type { CompanyAccess } from "../accounting/api";
import type { SetupConnection } from "./api";
import {
  headers,
  template,
  exportCurrent,
  planImport,
  type Dataset,
  type SetupState,
  type ImportIssue,
  type ImportRow,
} from "./import";
import "../operations/operations.css";
const labels: Record<Dataset, string> = {
  products: "Products and prices",
  customers: "Customers",
  suppliers: "Suppliers",
  items: "Stock items",
  recipes: "Recipes",
  staff: "Staff directory",
};
function download(name: string, text: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/csv;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
export default function StaffSetup({
  connection,
  company,
}: {
  connection: SetupConnection;
  company: CompanyAccess;
}) {
  const [data, setData] = useState<SetupState | null>(null),
    [dataset, setDataset] = useState<Dataset>("products"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [issues, setIssues] = useState<ImportIssue[]>([]),
    [confirmed, setConfirmed] = useState(false),
    [plan, setPlan] = useState<{
      id: string;
      key: string;
      filename: string;
      rows: ImportRow[];
      valid: boolean;
    } | null>(null);
  const admin = company.role === "administrator";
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
  async function refresh() {
    setBusy(true);
    setError("");
    setPlan(null);
    setIssues([]);
    setConfirmed(false);
    try {
      setData(await connection.read());
    } catch (e) {
      setData(null);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function fileSelected(file?: File) {
    if (!file || !data || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    setIssues([]);
    setPlan(null);
    setConfirmed(false);
    try {
      if (!/\.csv$/i.test(file.name) || file.size > 512000)
        throw Error("Choose a UTF-8 .csv file of at most 500 KB.");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(
          await file.arrayBuffer(),
        ),
        parsed = planImport(dataset, text, data),
        next = {
          id: crypto.randomUUID(),
          key: crypto.randomUUID(),
          filename: file.name.slice(0, 150),
          rows: parsed.records,
          valid: false,
        };
      setPlan(next);
      if (parsed.issues.length) {
        setIssues(parsed.issues);
        return;
      }
      const result = await connection.import(
        next.key,
        {
          id: next.id,
          dataset,
          filename: next.filename,
          rows: next.rows,
          confirmed: true,
        },
        true,
      );
      const found = result.issues ?? [];
      setIssues(
        found.map((i) => ({
          record: next.rows[i.record - 1]?._row ?? i.record,
          message: i.message,
        })),
      );
      setPlan({ ...next, valid: result.valid === true && found.length === 0 });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function commit() {
    if (!plan?.valid || !confirmed || busy) return;
    setBusy(true);
    setError("");
    let saved = false;
    try {
      const result = await connection.import(
        plan.key,
        {
          id: plan.id,
          dataset,
          filename: plan.filename,
          rows: plan.rows,
          confirmed: true,
        },
        false,
      );
      saved = true;
      setNotice(
        `Import ${result.id ?? plan.id} saved${result.replayed ? " (retry confirmed)" : ""}. No financial transaction or sign-in account was created.`,
      );
      setPlan(null);
      setIssues([]);
      setConfirmed(false);
      setData(await connection.read());
    } catch (e) {
      if (saved) setData(null);
      setError(
        (saved
          ? "Import saved, but refresh failed. Reload and check history before continuing. "
          : "") + (e as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }
  const datasets = (Object.keys(headers) as Dataset[]).filter(
    (d) => admin || d !== "staff",
  );
  return (
    <div className="operations">
      <div className="sales-title">
        <div>
          <p className="eyebrow">SOCANE · STAFF-MAINTAINED SETUP</p>
          <h1>Data setup & import</h1>
          <p>
            {company.name} · {company.role} · development workspace
          </p>
        </div>
        <Button
          disabled={busy}
          variant="outline"
          onClick={() => void refresh()}
        >
          Reload setup
        </Button>
      </div>
      <div className="accounting-notice">
        <p>
          Import reviewed master records only. Opening stock, balances,
          transactions, tax rates, payroll and account permissions use their
          controlled workflows. Staff directory entries do not grant access or
          send invitations. Production posting remains locked.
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
          {error ? "Reload setup to retry." : "Loading setup records…"}
        </p>
      ) : (
        <>
          <section className="panel sales-panel">
            <h2>Setup checklist</h2>
            <p>
              Counts show records present, not business approval or launch
              readiness. Review the actual values with the responsible worker
              and accountant.
            </p>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Setup area</th>
                    <th>Present</th>
                    <th>Next action</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Products and prices</td>
                    <td>
                      {data.sales.products.filter((p) => p.active).length}{" "}
                      active / {data.sales.products.length} total
                    </td>
                    <td>
                      <NavLink to="/workspace?view=sales">
                        Review sales records
                      </NavLink>
                    </td>
                  </tr>
                  <tr>
                    <td>Customers / suppliers</td>
                    <td>
                      {data.sales.customers.filter((p) => p.active).length} /{" "}
                      {data.operations.suppliers.filter((p) => p.active).length}{" "}
                      active
                    </td>
                    <td>Import real trading contacts</td>
                  </tr>
                  <tr>
                    <td>Stock items / recipes</td>
                    <td>
                      {data.operations.items.filter((p) => p.active).length} /{" "}
                      {data.operations.recipes.filter((p) => p.active).length}{" "}
                      active
                    </td>
                    <td>
                      <NavLink to="/workspace?view=production">
                        Review recipes and units
                      </NavLink>
                    </td>
                  </tr>
                  <tr>
                    <td>Account mappings</td>
                    <td>
                      {data.sales.settings ? "Sales present" : "Sales missing"}{" "}
                      ·{" "}
                      {data.operations.settings
                        ? "Stock present"
                        : "Stock missing"}
                    </td>
                    <td>
                      <NavLink to="/workspace?view=setup">
                        Review operational mappings
                      </NavLink>
                    </td>
                  </tr>
                  <tr>
                    <td>Company identity / fiscal periods</td>
                    <td>
                      {data.checks.company_profile
                        ? "Profile present"
                        : "Profile missing"}{" "}
                      · {data.checks.open_periods} open periods
                    </td>
                    <td>
                      <NavLink to="/workspace?view=company">
                        Review company identity
                      </NavLink>{" "}
                      · accountant confirms periods
                    </td>
                  </tr>
                  <tr>
                    <td>Opening stock records</td>
                    <td>{data.checks.opening_events} active events</td>
                    <td>
                      <NavLink to="/workspace?view=inventory">
                        Use controlled opening stock
                      </NavLink>
                    </td>
                  </tr>
                  <tr>
                    <td>Individual workspace access</td>
                    <td>{data.checks.individual_access} memberships</td>
                    <td>
                      Invitations remain deferred; directory records do not
                      grant access
                    </td>
                  </tr>
                  {admin && (
                    <tr>
                      <td>Staff directory</td>
                      <td>
                        {data.staff.filter((s) => s.active).length} active
                      </td>
                      <td>Administrator reviews business contact details</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <p>
              Recommended order: products → customers/suppliers → stock items →
              recipes → staff directory. Stock quantities, costs and opening
              balances are entered separately after review.
            </p>
          </section>
          <section className="panel sales-panel">
            <h2>Import reviewed CSV</h2>
            <fieldset disabled={busy}>
              <div className="ops-form-grid">
                <label>
                  Dataset
                  <select
                    value={dataset}
                    onChange={(e) => {
                      setDataset(e.target.value as Dataset);
                      setPlan(null);
                      setIssues([]);
                      setConfirmed(false);
                      setError("");
                      setNotice("");
                    }}
                  >
                    {datasets.map((d) => (
                      <option key={d} value={d}>
                        {labels[d]}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  CSV file
                  <input
                    key={dataset}
                    type="file"
                    accept=".csv,text/csv"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      void fileSelected(file);
                    }}
                  />
                </label>
              </div>
              <div className="sales-actions">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    download(
                      `caneflow-${dataset}-template.csv`,
                      template(dataset),
                    )
                  }
                >
                  Download blank template
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    download(
                      `caneflow-${dataset}-current.csv`,
                      exportCurrent(dataset, data),
                    )
                  }
                >
                  Export current records for editing
                </Button>
              </div>
            </fieldset>
            <p>
              UTF-8 CSV, comma-separated, up to 200 data records / 500 KB. Use
              exact decimal strings without currency symbols or thousands
              separators. active must be true or false. Keep phone numbers as
              text. Files stay in this browser; normalized records are sent for
              validation and saving.
            </p>
            <p>
              For new records, leave id blank and version blank or 0. For
              changes, export current records and retain their id/version. No
              records are deleted by importing. active=false deactivates a
              record. Blank optional fields clear existing values, including
              wholesale price. Spreadsheet-safe exports prefix formula-like text
              with an apostrophe; the importer reverses this escape. Literal
              leading apostrophes are doubled on export.
            </p>
            {dataset === "products" && (
              <p>
                sku is a unique code (up to 40 characters). size_ml is whole
                millilitres; price is the positive retail GHS price.
                wholesale_price is optional, and blank clears it. New records
                require your explicit active flag.
              </p>
            )}
            {(dataset === "customers" || dataset === "suppliers") && (
              <p>
                name is required. email, phone and address may be blank.
                Matching name/email records require an exported ID/version; they
                are not silently merged. Keep phone numbers as text to preserve
                leading zeros.
              </p>
            )}
            {dataset === "recipes" && (
              <p>
                One CSV record per ingredient: repeat the recipe
                name/output_sku/id/version/active, with a distinct input_sku and
                quantity_per_bottle. Matching records are grouped into one
                recipe. Import active raw/packaging inputs and finished output
                stock items first.
              </p>
            )}
            {dataset === "items" && (
              <p>
                kind: raw, packaging or finished. unit: kg, litre or piece.
                Finished items require a company product_sku; other kinds leave
                it blank. minimum is a nonnegative stock alert quantity, not
                opening stock.
              </p>
            )}
            {dataset === "staff" && (
              <p>
                Staff directory is administrator-only. staff_code is your
                business identifier; position is a job description, not an app
                permission. starts_on is YYYY-MM-DD or blank. Do not include
                salary, bank, government ID, tax or medical details.
              </p>
            )}
            {issues.length > 0 && (
              <div role="alert">
                <h3>Fix {issues.length} validation issue(s)</h3>
                <ul>
                  {issues.map((i, n) => (
                    <li key={n}>
                      CSV record {i.record}: {i.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {plan && (
              <>
                <h3>Review preview</h3>
                <p>
                  {plan.filename} · {plan.rows.length} normalized records ·{" "}
                  {plan.rows.filter((r) => r.version === 0).length} creates ·{" "}
                  {plan.rows.filter((r) => r.version > 0).length} updates ·{" "}
                  {plan.rows.filter((r) => !r.active).length} inactive
                </p>
                <p>
                  {plan.valid
                    ? "Server validation passed. No changes were saved. Validation repeats on commit."
                    : "Import is blocked until validation passes."}
                </p>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>CSV record</th>
                        <th>Action</th>
                        <th>Name / key</th>
                        <th>Reviewed fields</th>
                      </tr>
                    </thead>
                    <tbody>
                      {plan.rows.map((r, n) => (
                        <tr key={n}>
                          <td>{r._row}</td>
                          <td>
                            {r.version ? "Update v" + r.version : "Create"}
                          </td>
                          <td>
                            {String(r.name ?? r.sku ?? r.staff_code ?? "")}
                          </td>
                          <td>
                            <details>
                              <summary>Review record {r._row} fields</summary>
                              <pre
                                style={{
                                  whiteSpace: "pre-wrap",
                                  overflowWrap: "anywhere",
                                  maxWidth: 400,
                                }}
                              >
                                {JSON.stringify(r, null, 2)}
                              </pre>
                            </details>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <label className="sales-check">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    disabled={busy || !plan.valid}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />{" "}
                  I reviewed these values, creates/updates, prices,
                  optional-field clearing and active flags for this company.
                </label>
                <Button
                  disabled={busy || !plan.valid || !confirmed}
                  onClick={() => void commit()}
                >
                  Commit reviewed import
                </Button>
                <p>
                  Every record succeeds together or the batch rolls back. If the
                  network outcome is unclear, retry this same preview; do not
                  choose the file again until history is checked.
                </p>
              </>
            )}
          </section>
          {admin && (
            <section className="panel sales-panel">
              <h2>Staff directory</h2>
              <p>
                Business contact records only. Edit through an exported CSV and
                review preview. App access is managed separately.
              </p>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Code / name</th>
                      <th>Position</th>
                      <th>Work contact</th>
                      <th>Start / status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.staff.map((s) => (
                      <tr key={s.id}>
                        <td>
                          {s.staff_code} · {s.name}
                        </td>
                        <td>{s.position}</td>
                        <td>
                          {s.work_email}
                          <br />
                          {s.work_phone}
                        </td>
                        <td>
                          {s.starts_on ?? "Not supplied"} ·{" "}
                          {s.active ? "Active" : "Inactive"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {data.staff.length === 0 && (
                <p>No staff directory records entered.</p>
              )}
            </section>
          )}
          <section className="panel sales-panel">
            <h2>Recent import history</h2>
            <p>
              Successful committed batches only. Use the import ID when checking
              an uncertain network result. Failed validations and rolled-back
              batches are not saved.
            </p>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Time / dataset</th>
                    <th>File / records</th>
                    <th>Import ID</th>
                  </tr>
                </thead>
                <tbody>
                  {data.imports.slice(0, 20).map((i) => (
                    <tr key={i.id}>
                      <td>
                        {i.created_at} · {labels[i.dataset]}
                      </td>
                      <td>
                        {i.filename} · {i.record_count}
                      </td>
                      <td style={{ overflowWrap: "anywhere" }}>{i.id}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {data.imports.length === 0 && <p>No imports committed yet.</p>}
          </section>
        </>
      )}
    </div>
  );
}
