import { test, expect } from "@playwright/test";
test("chart filters and exact demo journal posting", async ({ page }) => {
  await page.goto("/#/accounting");
  await expect(
    page.getByText("Accounting sandbox", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Account type" })
    .selectOption("Revenue");
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await page.getByRole("button", { name: "New demo journal" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("textbox", { name: "Reference", exact: true })
    .fill("DEMO-TEST-005");
  await dialog
    .getByRole("textbox", { name: "Description", exact: true })
    .fill("Synthetic precise journal");
  await dialog
    .getByRole("combobox", { name: "Account 1", exact: true })
    .selectOption("1010");
  await dialog
    .getByRole("combobox", { name: "Account 2", exact: true })
    .selectOption("3000");
  await dialog
    .getByRole("textbox", { name: "Debit 1", exact: true })
    .fill("0.3001");
  await dialog
    .getByRole("textbox", { name: "Credit 2", exact: true })
    .fill("0.3");
  await dialog.getByRole("button", { name: "Post demo journal" }).click();
  await expect(dialog.getByRole("alert")).toContainText("not balanced");
  await dialog
    .getByRole("textbox", { name: "Credit 2", exact: true })
    .fill("0.3001");
  await dialog.getByRole("button", { name: "Post demo journal" }).click();
  await expect(page.getByRole("status")).toContainText("Posted DEMO-TEST-005");
  await expect(
    page.getByRole("button", { name: "DEMO-TEST-005", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Trial balance", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  expect((await download).suggestedFilename()).toBe(
    "caneflow-synthetic-trial-balance.csv",
  );
  await expect(page.locator("tfoot")).toContainText("Balanced totals");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("linked reversals preserve journals and period locks reject new entries", async ({
  page,
}) => {
  await page.goto("/#/accounting");
  await page.getByRole("tab", { name: "Journals", exact: true }).click();
  await page
    .getByRole("button", { name: "DEMO-UTIL-001", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Reverse journal", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Reason", exact: true })
    .fill("Synthetic correction");
  await page.getByRole("button", { name: "Create demo reversal" }).click();
  await expect(page.getByRole("status")).toContainText(
    "original entry is preserved",
  );
  await expect(
    page.getByRole("button", { name: "REV-DEMO-UTIL-001", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Fiscal periods", exact: true }).click();
  const december = page.getByRole("row").filter({ hasText: "December 2026" });
  await december
    .getByRole("button", { name: "Lock period", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Reason", exact: true })
    .fill("Synthetic month-end close");
  await page.getByRole("button", { name: "Confirm period change" }).click();
  await expect(december).toContainText("Locked");
  await page.getByRole("button", { name: "New demo journal" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("textbox", { name: "Reference", exact: true })
    .fill("LOCKED-TEST");
  await dialog
    .getByRole("textbox", { name: "Description", exact: true })
    .fill("Synthetic locked period check");
  await dialog
    .getByRole("combobox", { name: "Account 1", exact: true })
    .selectOption("1010");
  await dialog
    .getByRole("combobox", { name: "Account 2", exact: true })
    .selectOption("3000");
  await dialog.getByRole("textbox", { name: "Debit 1", exact: true }).fill("1");
  await dialog
    .getByRole("textbox", { name: "Credit 2", exact: true })
    .fill("1");
  await dialog.getByRole("button", { name: "Post demo journal" }).click();
  await expect(dialog.getByRole("alert")).toContainText("period is locked");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("tab", { name: "Audit trail", exact: true }).click();
  await expect(page.getByText("Period locked", { exact: true })).toBeVisible();
});
test("the original company logo loads across branded surfaces", async ({
  page,
  isMobile,
}) => {
  await page.goto("/");
  const logo = page.locator(".sidebar-logo img");
  await expect(logo).toHaveAttribute("src", "/brand/socane-logo.png");
  await expect
    .poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(4500);
  if (isMobile) await page.getByRole("button", { name: "Open menu" }).click();
  await expect(logo).toBeVisible();
  await page.goto("/#/workspace");
  await expect(page.locator(".auth-logo img")).toBeVisible();
  await page.goto("/#/accounting");
  await page.getByRole("tab", { name: "General ledger" }).click();
  await page
    .getByRole("combobox", { name: "Ledger account" })
    .selectOption("1010");
  await expect(page.locator("tbody")).toContainText("GHS 27,429.7500");
});
