import { it, expect } from "vitest";
import { guideSteps } from "../src/features/workspace/WorkspaceGuide";
it("keeps walkthrough destinations within each actual role permission set", () => {
  const allowed = {
    administrator: [
      "overview",
      "company",
      "data_setup",
      "purchases",
      "locations",
      "wip",
      "production",
      "measurements",
      "counts",
      "sales",
      "returns",
      "reconciliation",
      "recovery",
      "acceptance",
    ],
    accountant: [
      "overview",
      "purchases",
      "locations",
      "wip",
      "production",
      "measurements",
      "sales",
      "returns",
      "reconciliation",
      "acceptance",
    ],
    production: [
      "inventory",
      "wip",
      "production",
      "measurements",
      "acceptance",
    ],
    inventory: ["inventory", "locations", "counts", "acceptance"],
    sales: ["sales", "pos", "returns", "acceptance"],
  };
  for (const role of Object.keys(allowed) as (keyof typeof allowed)[]) {
    const steps = guideSteps(role);
    expect(steps.length).toBeGreaterThan(2);
    expect(new Set(steps.map((s) => s.title)).size).toBe(steps.length);
    for (const step of steps) {
      expect(allowed[role]).toContain(step.view);
      expect(step.do.length).toBeGreaterThan(30);
      expect(step.check.length).toBeGreaterThan(20);
    }
  }
});
it("distinguishes a tour from actual acceptance, payroll, tax approval and physical stock actions", () => {
  for (const role of [
    "administrator",
    "accountant",
    "production",
    "inventory",
    "sales",
  ] as const) {
    const text = JSON.stringify(guideSteps(role));
    expect(text).toContain("No guide step creates a record");
    expect(text).toContain("does not record a test pass");
    expect(text).toContain("development");
  }
  const production = JSON.stringify(guideSteps("production"));
  expect(production).toContain("Do not record a second direct batch");
  expect(production).toContain("employee hours");
  expect(production).toContain("Finance reviews");
});
