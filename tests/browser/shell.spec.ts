import { test, expect } from "@playwright/test";
test("demo filters, searches and exports visible rows", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("DEMO WORKSPACE", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Business overview" }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Date range" })
    .selectOption("Last month");
  await expect(page.getByText("November 2026", { exact: true })).toBeVisible();
  await expect(page.getByText("Demo November customer")).toBeVisible();
  await expect(page.getByText("Osu Fresh Market")).toHaveCount(0);
  await page
    .getByRole("combobox", { name: "Date range" })
    .selectOption("This month");
  await page.getByRole("textbox", { name: "Search transactions" }).fill("Osu");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  expect((await download).suggestedFilename()).toBe(
    "caneflow-demo-transactions.csv",
  );
  await page.getByRole("button", { name: "New transaction" }).click();
  await expect(page.getByRole("status")).toContainText(
    "Nothing has been created",
  );
});
test("navigation and theme remain accessible", async ({ page, isMobile }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Use dark mode" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  if (isMobile) await page.getByRole("button", { name: "Open menu" }).click();
  else {
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await page.getByRole("button", { name: "Expand sidebar" }).click();
  }
  await page.getByRole("link", { name: "Accounting", exact: true }).click();
  await expect(
    page.getByText("Accounting sandbox", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "Chart of accounts" }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Accounting", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("login clearly distinguishes demo from business access", async ({
  page,
}) => {
  await page.goto("/#/workspace");
  await expect(
    page.getByRole("heading", { name: "Welcome back", exact: true }),
  ).toBeVisible();
  if (await page.getByText("Supabase setup required", { exact: true }).count())
    await expect(
      page.getByText("Supabase setup required", { exact: true }),
    ).toBeVisible();
  else
    await expect(
      page.getByRole("textbox", { name: "Email", exact: true }),
    ).toBeVisible();
  await expect(page.getByText("DEMO WORKSPACE", { exact: true })).toHaveCount(
    0,
  );
  await page.getByRole("link", { name: /Explore.*demo/i }).click();
  await expect(
    page.getByRole("heading", { name: "Business overview" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
