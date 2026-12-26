import { test, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";
test("capture the demo at desktop and mobile sizes", async ({
  page,
  isMobile,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Business overview" }),
  ).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.locator(".recharts-surface").first().waitFor();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await mkdir("docs/screenshots", { recursive: true });
  await page.screenshot({
    path: `docs/screenshots/${isMobile ? "mobile" : "desktop"}-light.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Use dark mode" }).click();
  await page.screenshot({
    path: `docs/screenshots/${isMobile ? "mobile" : "desktop"}-dark.png`,
    fullPage: true,
    animations: "disabled",
  });
  expect(errors).toEqual([]);
});
