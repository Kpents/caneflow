/** Exact fixed-point GHS arithmetic. Amounts cross boundaries as decimal strings. */
export const SCALE = 10_000n;
export function units(value: string): bigint {
  if (!/^(0|[1-9]\d{0,15})(\.\d{1,4})?$/.test(value)) {
    throw new Error(
      "Use a nonnegative amount with up to 16 whole digits and 4 decimal places.",
    );
  }
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(4, "0"));
}
export function decimal(value: bigint): string {
  const absolute = value < 0n ? -value : value;
  return `${value < 0n ? "-" : ""}${absolute / SCALE}.${String(absolute % SCALE).padStart(4, "0")}`;
}
export function exactMoney(value: bigint): string {
  const [whole, fraction] = decimal(value).split(".");
  return `GHS ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fraction}`;
}
export type AccountType =
  "Asset" | "Liability" | "Equity" | "Revenue" | "Expense";
export interface Account {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  active: boolean;
}
export interface JournalLine {
  accountId: string;
  debit: string;
  credit: string;
}
export interface JournalDraft {
  key: string;
  reference: string;
  date: string;
  description: string;
  lines: JournalLine[];
}
export interface Journal extends JournalDraft {
  id: string;
  postedAt: string;
  reversalOf?: string;
}
export interface FiscalPeriod {
  id: string;
  name: string;
  start: string;
  end: string;
  locked: boolean;
}
export interface AuditEvent {
  actor?: string;
  id: string;
  at: string;
  action: string;
  detail: string;
}
export interface LedgerState {
  accounts: Account[];
  journals: Journal[];
  periods: FiscalPeriod[];
  audit: AuditEvent[];
}

export const starterAccounts: Account[] = [
  ["1000", "Cash on hand", "Asset"],
  ["1010", "Bank account", "Asset"],
  ["1020", "Mobile money", "Asset"],
  ["1100", "Accounts receivable", "Asset"],
  ["1200", "Raw materials", "Asset"],
  ["1210", "Packaging materials", "Asset"],
  ["1220", "Work in progress", "Asset"],
  ["1230", "Finished goods", "Asset"],
  ["1500", "Equipment", "Asset"],
  ["2000", "Accounts payable", "Liability"],
  ["2100", "Tax control — unconfigured", "Liability"],
  ["3000", "Owner capital", "Equity"],
  ["3100", "Opening balance clearing", "Equity"],
  ["3200", "Retained earnings", "Equity"],
  ["4000", "Wholesale juice sales", "Revenue"],
  ["4010", "Retail juice sales", "Revenue"],
  ["5000", "Cost of goods sold", "Expense"],
  ["5100", "Spoilage and wastage", "Expense"],
  ["6000", "Wages and salaries", "Expense"],
  ["6100", "Utilities", "Expense"],
  ["6200", "Transport", "Expense"],
].map(([code, name, type]) => ({
  id: code,
  code,
  name,
  type: type as AccountType,
  active: true,
}));

function validDate(value: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !isNaN(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
export function totals(lines: JournalLine[]) {
  return lines.reduce(
    (sum, line) => ({
      debit: sum.debit + units(line.debit),
      credit: sum.credit + units(line.credit),
    }),
    { debit: 0n, credit: 0n },
  );
}
export function validateDraft(
  state: LedgerState,
  draft: JournalDraft,
  allowHistoricalAccount = false,
) {
  if (!draft.key || !draft.reference.trim() || draft.reference.length > 80)
    throw new Error("A unique reference is required (maximum 80 characters).");
  if (!draft.description.trim() || draft.description.length > 500)
    throw new Error("A description is required (maximum 500 characters).");
  if (!validDate(draft.date)) throw new Error("Enter a valid posting date.");
  const period = state.periods.find(
    (p) => p.start <= draft.date && p.end >= draft.date,
  );
  if (!period) throw new Error("No fiscal period covers this date.");
  if (period.locked)
    throw new Error("This fiscal period is locked. Choose an open period.");
  if (draft.lines.length < 2 || draft.lines.length > 100)
    throw new Error("A journal needs between 2 and 100 lines.");
  for (const line of draft.lines) {
    if (
      !state.accounts.some(
        (a) => a.id === line.accountId && (a.active || allowHistoricalAccount),
      )
    )
      throw new Error("Every line must use an active account.");
    const debit = units(line.debit),
      credit = units(line.credit);
    if (debit > 0n === credit > 0n)
      throw new Error(
        "Each line needs a positive debit or credit, never both.",
      );
  }
  const result = totals(draft.lines);
  if (result.debit !== result.credit)
    throw new Error(
      "Journal is not balanced. Total debits must equal total credits.",
    );
  return result;
}

/** Presentation sandbox only. The live boundary must be the PostgreSQL RPC. */
export function postDemo(
  state: LedgerState,
  draft: JournalDraft,
  now = new Date().toISOString(),
): LedgerState {
  return commitDemo(state, draft, now);
}
function requestPayload(draft: JournalDraft) {
  return JSON.stringify({
    key: draft.key,
    reference: draft.reference,
    date: draft.date,
    description: draft.description,
    lines: draft.lines.map((l) => ({
      accountId: l.accountId,
      debit: l.debit,
      credit: l.credit,
    })),
  });
}
function commitDemo(
  state: LedgerState,
  input: JournalDraft,
  now = new Date().toISOString(),
  reversalOf?: string,
): LedgerState {
  const draft = {
    ...input,
    reference: input.reference.trim(),
    description: input.description.trim(),
  };
  const previous = state.journals.find((j) => j.key === draft.key);
  if (previous) {
    if (
      requestPayload(previous) !== requestPayload(draft) ||
      previous.reversalOf !== reversalOf
    )
      throw new Error(
        "Idempotency key already belongs to a different request.",
      );
    return state;
  }
  validateDraft(state, draft, !!reversalOf);
  if (state.journals.some((j) => j.reference === draft.reference))
    throw new Error("This reference has already been posted.");
  if (reversalOf && state.journals.some((j) => j.reversalOf === reversalOf))
    throw new Error("This journal has already been reversed.");
  const journal: Journal = {
    ...structuredClone(draft),
    id: draft.key,
    postedAt: now,
    ...(reversalOf ? { reversalOf } : {}),
  };
  return {
    ...state,
    journals: [...state.journals, journal],
    audit: [
      ...state.audit,
      {
        id: draft.key,
        at: now,
        action: reversalOf ? "Journal reversed" : "Journal posted",
        detail: `${draft.reference} · ${draft.description}`,
      },
    ],
  };
}
export function reverseDemo(
  state: LedgerState,
  id: string,
  key: string,
  date: string,
  reason: string,
): LedgerState {
  const original = state.journals.find((j) => j.id === id);
  if (!original) throw new Error("Original journal not found.");
  if (original.reversalOf)
    throw new Error("A reversal cannot itself be reversed in this foundation.");
  if (!reason.trim() || reason.length > 400)
    throw new Error("A reversal reason is required (maximum 400 characters).");
  return commitDemo(
    state,
    {
      key,
      reference:
        original.reference.length <= 76
          ? `REV-${original.reference}`
          : `REV-${key}`,
      date,
      description: `Reversal: ${reason}`,
      lines: original.lines.map((l) => ({
        ...l,
        debit: l.credit,
        credit: l.debit,
      })),
    },
    undefined,
    id,
  );
}
export function setPeriodLock(
  state: LedgerState,
  id: string,
  locked: boolean,
  reason: string,
): LedgerState {
  if (!reason.trim() || reason.length > 500)
    throw new Error("A reason is required for a period status change.");
  const period = state.periods.find((p) => p.id === id);
  if (!period) throw new Error("Fiscal period not found.");
  if (period.locked === locked) return state;
  return {
    ...state,
    periods: state.periods.map((p) => (p.id === id ? { ...p, locked } : p)),
    audit: [
      ...state.audit,
      {
        id: crypto.randomUUID(),
        at: new Date().toISOString(),
        action: locked ? "Period locked" : "Period reopened",
        detail: `${period.name} · ${reason}`,
      },
    ],
  };
}
export function trialBalance(
  state: LedgerState,
  from = "0001-01-01",
  to = "9999-12-31",
) {
  const posted = state.journals.filter((j) => j.date >= from && j.date <= to);
  return state.accounts.map((account) => {
    const lines = posted.flatMap((j) =>
      j.lines.filter((l) => l.accountId === account.id),
    );
    const { debit, credit } = totals(lines),
      balance = debit - credit;
    return {
      ...account,
      debit,
      credit,
      balance,
      debitBalance: balance > 0n ? balance : 0n,
      creditBalance: balance < 0n ? -balance : 0n,
    };
  });
}
export function createDemoLedger(): LedgerState {
  let state: LedgerState = {
    accounts: structuredClone(starterAccounts),
    journals: [],
    periods: [
      {
        id: "nov-2026",
        name: "November 2026",
        start: "2026-11-01",
        end: "2026-11-30",
        locked: true,
      },
      {
        id: "dec-2026",
        name: "December 2026",
        start: "2026-12-01",
        end: "2026-12-31",
        locked: false,
      },
      {
        id: "jan-2027",
        name: "January 2027",
        start: "2027-01-01",
        end: "2027-01-31",
        locked: false,
      },
    ],
    audit: [],
  };
  const fixtures: JournalDraft[] = [
    {
      key: "sample-opening",
      reference: "DEMO-OPEN-001",
      date: "2026-12-01",
      description: "Synthetic opening capital",
      lines: [
        { accountId: "1010", debit: "25000", credit: "0" },
        { accountId: "3000", debit: "0", credit: "25000" },
      ],
    },
    {
      key: "sample-sale",
      reference: "DEMO-SALE-001",
      date: "2026-12-20",
      description: "Synthetic wholesale juice sale — no tax calculation",
      lines: [
        { accountId: "1100", debit: "2880", credit: "0" },
        { accountId: "4000", debit: "0", credit: "2880" },
      ],
    },
    {
      key: "sample-collection",
      reference: "DEMO-RCPT-001",
      date: "2026-12-24",
      description: "Synthetic customer settlement",
      lines: [
        { accountId: "1010", debit: "2880", credit: "0" },
        { accountId: "1100", debit: "0", credit: "2880" },
      ],
    },
    {
      key: "sample-expense",
      reference: "DEMO-UTIL-001",
      date: "2026-12-24",
      description: "Synthetic utility expense",
      lines: [
        { accountId: "6100", debit: "450.25", credit: "0" },
        { accountId: "1010", debit: "0", credit: "450.25" },
      ],
    },
  ];
  for (const fixture of fixtures)
    state = postDemo(state, fixture, "2026-12-24T10:00:00.000Z");
  return state;
}
