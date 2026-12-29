import { useEffect, useRef, useState } from "react";
import { NavLink } from "react-router-dom";
import { Button } from "../../components/ui/button";
import type { CompanyAccess, WorkspaceRole } from "../accounting/api";
export interface GuideStep {
  title: string;
  view: string;
  do: string;
  check: string;
}
export function guideSteps(role: WorkspaceRole): GuideStep[] {
  const finance = role === "administrator" || role === "accountant",
    admin = role === "administrator",
    production = role === "production";
  const steps: GuideStep[] = [
    {
      title: "Know your workspace",
      view: finance ? "overview" : role === "sales" ? "sales" : "inventory",
      do: "Check the selected company, your role and the development label. Public demo data is synthetic; signed-in company records are separate. Use only reviewed development records for practice.",
      check:
        "You are in the intended company. No guide step creates a record or grants access.",
    },
  ];
  if (admin)
    steps.push(
      {
        title: "Review company identity and accounts",
        view: "company",
        do: "Enter confirmed company details. Then use Accounting for the accountant-reviewed chart, fiscal periods and openings, and Operational setup for stock/payment mappings. Saving identity does not approve taxes or production posting.",
        check:
          "Legal/tax details and opening setup still need accountant approval.",
      },
      {
        title: "Prepare actual master data",
        view: "data_setup",
        do: "Use the blank templates, validate an import, review its preview and commit only approved contacts, products, stock items and recipes. Staff directory entries do not create sign-in accounts.",
        check:
          "No invented quantities, costs, prices or memberships. Invitations remain a separate administrator task.",
      },
    );
  if (finance)
    steps.push({
      title: "Receive stock and record expenses",
      view: "purchases",
      do: "Record an actual received supplier bill with quantities, costs, batch, expiry and location. Record actual labour/overhead bills as expenses before allocating them. Payment entries describe money already paid.",
      check:
        "Stock/payables and the linked journals agree. Attach the original evidence through Receipts & evidence.",
    });
  if (finance || role === "inventory" || production)
    steps.push({
      title: "Locate and inspect physical stock",
      view: production ? "inventory" : "locations",
      do: production
        ? "Check available unexpired inputs and their location. Inventory staff can move the required lots into the production area."
        : "Review stock by location. Administrators add real locations; inventory/finance record physical lot transfers. Existing Unassigned lots need an actual verified move, not a guessed location.",
      check:
        "Quantities and expiry match the physical lots. Transfers preserve total cost and do not create income or expense.",
    });
  if (finance || production)
    steps.push(
      {
        title: "Use the staged WIP workflow",
        view: "wip",
        do: finance
          ? "Select a dedicated reviewed WIP asset, issue actual recipe inputs, reserve a recorded expense in a reviewed cost pool, and allocate actual minutes. Review job/ledger control before completion."
          : "Issue actual inputs to WIP in the selected area. Finance reviews recorded labour/overhead costs and allocation minutes. Complete the whole job only after required cost review and actual output verification.",
        check:
          "No finished bottles exist until completion. Materials are not consumed twice. A failed job uses a finance-reviewed write-off; cancellation is only for physically restored inputs.",
      },
      {
        title: "Choose one production route",
        view: "production",
        do: "Direct batch entry remains available for work completed in one transaction. Do not record a second direct batch for output already completed through WIP. Use linked corrections for mistakes.",
        check:
          "One physical output has one source batch and one stock/cost history.",
      },
      {
        title: "Record actual yield and run time",
        view: "measurements",
        do: "Select the batch and its actual cane kg inputs. Enter measured undiluted juice litres and UTC/Ghana run times. These observations do not create employee hours, wage costs or more stock.",
        check:
          "L/kg and L/hour use measured facts. Missing measurements stay visible; revisions and withdrawals retain history.",
      },
    );
  if (role === "inventory" || admin)
    steps.push({
      title: "Count stock with independent review",
      view: "counts",
      do: "Enter a physical count against specific lots and locations. The reporting worker submits it; a different finance reviewer approves any adjustment and reviewed found-stock cost.",
      check:
        "Saving a draft changes no stock. Stale quantities require a recount; self-approval is blocked.",
    });
  if (finance || role === "sales")
    steps.push(
      {
        title: "Quote, invoice or record paid checkout",
        view: role === "sales" ? "pos" : "sales",
        do: "Choose the actual customer, reviewed retail/wholesale price and stock location. Prepare drafts for finance posting or use authorized POS for a paid sale. Record only money already received; the app does not initiate an external charge.",
        check:
          "Stock is consumed only from the selected location. Documents remain development commercial records, not approved statutory tax invoices.",
      },
      {
        title: "Handle returns and corrections",
        view: "returns",
        do: finance
          ? "Inspect the original sold batch, record the actual return disposition and restock location, and review its credit/refund. Correct downstream use before reversing source stock or WIP."
          : "Review return history and provide the inspected original sold batch details to finance. Financial return/refund actions require finance permissions.",
        check:
          "Original prices/costs and expiry stay traceable. Never replace a posted fact by deleting its history.",
      },
    );
  if (finance)
    steps.push({
      title: "Reconcile and review reports",
      view: "reconciliation",
      do: "Match actual bank/mobile-money statements to book entries, explain differences and finalize. Review dated financial reports plus inventory, receivables, payables and WIP controls.",
      check:
        "Unexplained differences are resolved before official use. A walkthrough is not an accountant sign-off.",
    });
  if (admin)
    steps.push({
      title: "Prepare a recoverable export",
      view: "recovery",
      do: "Export a consistent encrypted company copy with a strong private passphrase kept separately. Finish pending evidence uploads and use the trusted isolated recovery procedure.",
      check:
        "A logical export/drill does not prove a full hosted Auth/database/Storage restore. Keep backups and passphrases outside the public repository.",
    });
  steps.push({
    title: "Record actual staff acceptance",
    view: "acceptance",
    do: "Use the staff acceptance guide to record real role/device observations, connected source records, issues and fresh retests. Administrator rehearsals are labelled separately.",
    check:
      "Reading this tour does not record a test pass, provision staff access or unlock production posting.",
  });
  return steps;
}
export default function WorkspaceGuide({
  company,
  onClose,
}: {
  company: CompanyAccess;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(0),
    steps = guideSteps(company.role),
    heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [index]);
  const step = steps[index];
  return (
    <section className="panel sales-panel" aria-label="App walkthrough">
      <div className="sales-title">
        <h2 ref={heading} tabIndex={-1}>
          {step ? "App walkthrough" : "Walkthrough finished"}
        </h2>
        <Button variant="outline" onClick={onClose}>
          Close guide
        </Button>
      </div>
      {step ? (
        <>
          <p role="status">
            Step {index + 1} of {steps.length} · {company.role} · {company.name}
          </p>
          <label>
            Walkthrough step
            <select
              value={index}
              onChange={(e) => setIndex(Number(e.target.value))}
            >
              {steps.map((s, i) => (
                <option key={s.title} value={i}>
                  {i + 1}. {s.title}
                </option>
              ))}
            </select>
          </label>
          <h3>{step.title}</h3>
          <p>{step.do}</p>
          <p>
            <b>Check:</b> {step.check}
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <Button asChild>
              <NavLink to={"/workspace?view=" + step.view}>
                Open step module
              </NavLink>
            </Button>
            <Button
              variant="outline"
              disabled={index === 0}
              onClick={() => setIndex(index - 1)}
            >
              Previous step
            </Button>
            <Button onClick={() => setIndex(index + 1)}>
              {index === steps.length - 1 ? "Finish walkthrough" : "Next step"}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p>
            You reached the end of the guide. Practice only with approved
            development records and use Staff acceptance testing to record
            actual observations. No acceptance result or launch approval was
            created.
          </p>
          <Button onClick={() => setIndex(0)}>Restart walkthrough</Button>
        </>
      )}
    </section>
  );
}
