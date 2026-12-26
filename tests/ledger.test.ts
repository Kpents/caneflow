import { describe, it, expect } from "vitest";
import {
  createDemoLedger,
  units,
  decimal,
  postDemo,
  reverseDemo,
  setPeriodLock,
  trialBalance,
  type JournalDraft,
} from "../src/features/accounting/ledger";
const draft = (): JournalDraft => ({
  key: "test-1",
  reference: "TEST-1",
  date: "2026-12-25",
  description: "Synthetic decimal test",
  lines: [
    { accountId: "1010", debit: "0.1", credit: "0" },
    { accountId: "1010", debit: "0.2", credit: "0" },
    { accountId: "3000", debit: "0", credit: "0.3" },
  ],
});
describe("exact monetary boundary", () => {
  it("represents decimal arithmetic without floating point", () => {
    expect(units("0.1") + units("0.2")).toBe(units("0.3"));
    expect(decimal(units("9999999999999999.9999"))).toBe(
      "9999999999999999.9999",
    );
    expect(decimal(-1n)).toBe("-0.0001");
  });
  it.each([
    "-1",
    "1.00001",
    "1e3",
    "NaN",
    "Infinity",
    "1,000",
    "01",
    "10000000000000000",
    "",
    " 1",
  ])("rejects unsafe input %s", (value) => {
    expect(() => units(value)).toThrow();
  });
});
describe("demo ledger state transitions", () => {
  it("normalizes references and compares payloads without relying on object property order", () => {
    const state = createDemoLedger();
    const input = draft();
    const posted = postDemo(state, { ...input, reference: "  TEST-1  " });
    const reordered = {
      description: input.description,
      lines: input.lines,
      date: input.date,
      reference: input.reference,
      key: input.key,
    };
    expect(postDemo(posted, reordered)).toBe(posted);
    expect(() =>
      postDemo(posted, { ...input, key: "another-key", reference: " TEST-1 " }),
    ).toThrow(/reference/);
  });
  it("can reverse a maximum-length reference without truncating its audit history", () => {
    const state = postDemo(createDemoLedger(), {
      ...draft(),
      reference: "R".repeat(80),
    });
    expect(
      reverseDemo(
        state,
        "test-1",
        "reversal-max-ref",
        "2026-12-26",
        "Synthetic correction",
      ).journals.at(-1)!.reversalOf,
    ).toBe("test-1");
  });
  it("balances each journal and the full trial balance", () => {
    const state = postDemo(createDemoLedger(), draft());
    const balance = trialBalance(state);
    expect(
      balance.reduce((s, a) => s + a.debitBalance - a.creditBalance, 0n),
    ).toBe(0n);
    expect(balance.find((a) => a.code === "1010")!.balance).toBe(
      units("27430.05"),
    );
  });
  it("is immutable and idempotent, including after period lock", () => {
    const state = createDemoLedger();
    const posted = postDemo(state, draft());
    expect(state.journals).toHaveLength(4);
    expect(postDemo(posted, draft())).toBe(posted);
    const locked = setPeriodLock(
      posted,
      "dec-2026",
      true,
      "Close sample period",
    );
    expect(postDemo(locked, draft())).toBe(locked);
    expect(() =>
      postDemo(posted, { ...draft(), description: "Different payload" }),
    ).toThrow(/different request/);
  });
  it("blocks unbalanced entries and duplicate references", () => {
    const state = createDemoLedger();
    const invalid = draft();
    invalid.lines[2].credit = "0.4";
    expect(() => postDemo(state, invalid)).toThrow(/not balanced/);
    const posted = postDemo(state, draft());
    expect(() => postDemo(posted, { ...draft(), key: "new-key" })).toThrow(
      /reference/,
    );
  });
  it("requires valid dates, open periods and active accounts", () => {
    const state = createDemoLedger();
    expect(() => postDemo(state, { ...draft(), date: "2026-11-01" })).toThrow(
      /locked/,
    );
    expect(() => postDemo(state, { ...draft(), date: "2026-02-30" })).toThrow(
      /valid posting date/,
    );
    expect(() => postDemo(state, { ...draft(), date: "2028-01-01" })).toThrow(
      /No fiscal period/,
    );
    const invalid = draft();
    invalid.lines[0].accountId = "unknown";
    expect(() => postDemo(state, invalid)).toThrow(/active account/);
  });
  it("retains original entries and links a single inverse reversal", () => {
    const state = createDemoLedger();
    const reversed = reverseDemo(
      state,
      "sample-expense",
      "reverse-1",
      "2026-12-26",
      "Incorrect synthetic expense",
    );
    expect(reversed.journals).toHaveLength(5);
    expect(reversed.journals[3]).toEqual(state.journals[3]);
    expect(trialBalance(reversed).find((a) => a.code === "6100")!.balance).toBe(
      0n,
    );
    expect(() =>
      reverseDemo(
        reversed,
        "sample-expense",
        "reverse-2",
        "2026-12-26",
        "Again",
      ),
    ).toThrow(/already been/);
    expect(() =>
      reverseDemo(reversed, "reverse-1", "reverse-3", "2026-12-26", "Again"),
    ).toThrow(/cannot itself/);
  });
  it("filters trial balance by posting date and audits period changes", () => {
    const state = createDemoLedger();
    expect(
      trialBalance(state, "2026-12-20", "2026-12-20").find(
        (a) => a.code === "1100",
      )!.balance,
    ).toBe(units("2880"));
    expect(() => setPeriodLock(state, "dec-2026", true, "")).toThrow(/reason/);
    const locked = setPeriodLock(state, "dec-2026", true, "Synthetic close");
    expect(locked.audit.at(-1)!.action).toBe("Period locked");
    expect(state.periods[1].locked).toBe(false);
  });
});
