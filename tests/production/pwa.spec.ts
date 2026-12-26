import { test, expect } from "@playwright/test";
test("production manifest and static shell work offline", async ({
  page,
  context,
  request,
}) => {
  const manifest = await request.get("./manifest.webmanifest");
  expect(manifest.ok()).toBe(true);
  expect((await manifest.json()).short_name).toBe("CaneFlow");
  await page.goto("./");
  await expect(
    page.getByRole("heading", { name: "Business overview" }),
  ).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller))
    .toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Business overview" }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator(".sidebar-logo img")
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBe(4500);
  await page.goto("./#/accounting");
  await expect(
    page.getByRole("heading", { name: "Accounting", exact: true }),
  ).toBeVisible();
  await context.setOffline(false);
});
