import { test, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";
test("accounting and sign-in previews retain the SoCane identity", async ({
  page,
  isMobile,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await mkdir("docs/screenshots", { recursive: true });
  await page.goto("/#/accounting");
  await expect(
    page.getByRole("heading", { name: "Accounting", exact: true }),
  ).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: `docs/screenshots/${isMobile ? "mobile" : "desktop"}-accounting.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: "New demo journal" }).click();
  const bounds = await page.getByRole("dialog").boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
  await page.screenshot({
    path: `docs/screenshots/${isMobile ? "mobile" : "desktop"}-journal.png`,
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await page.goto("/#/workspace");
  await expect(page.locator(".auth-logo img")).toBeVisible();
  await page.screenshot({
    path: `docs/screenshots/${isMobile ? "mobile" : "desktop"}-signin.png`,
    fullPage: true,
  });
  expect(errors).toEqual([]);
});
