import { test, expect, type Page } from "@playwright/test";
import { decryptBackup } from "../../src/lib/recovery/encryption";
const company = "33333333-0000-4000-8000-000000000001",
  user = "33333333-0000-4000-8000-000000000010";
async function mock(page: Page, role = "administrator", reservation = false) {
  const launch: any = {
    profile: null,
    reconciliations: [],
    lines: [
      {
        id: "33333333-0000-4000-8000-000000000020",
        account_id: "bank",
        date: "2026-12-24",
        reference: "SYN-DEPOSIT",
        description: "Synthetic deposit",
        amount: "100.0000",
      },
    ],
  };
  const operation: any = {
    suppliers: [],
    items: [],
    lots: [],
    recipes: [],
    events: [
      {
        id: "expense",
        kind: "expense",
        reference: "SYN-EXP",
        date: "2026-12-24",
        due_date: "2026-12-31",
        supplier_id: null,
        document_id: null,
        amount: "100.0000",
        paid: "0",
        detail: {},
        journal_id: "j",
        reversal_id: null,
      },
    ],
    settings: null,
    accounts: [],
    products: [],
  };
  const business = {
    ledger: {
      accounts: [
        {
          id: "bank",
          code: "1010",
          name: "Synthetic bank",
          type: "Asset",
          active: true,
        },
      ],
      journals: [],
      periods: [],
      audit: [],
    },
    sales: {
      customers: [],
      products: [],
      invoices: [],
      receipts: [],
      settings: null,
      accounts: [],
    },
    operations: operation,
  };
  const attachments: any[] = reservation
    ? [
        {
          id: "33333333-0000-4000-8000-000000000030",
          event_id: "expense",
          name: "original.pdf",
          mime: "application/pdf",
          bytes: 4,
          path: company + "/expense/33333333-0000-4000-8000-000000000030.pdf",
          state: "pending",
        },
      ]
    : [];
  const objects = new Map<string, Buffer>();
  const commands: any[] = [];
  const payload = Buffer.from(
    JSON.stringify({ sub: user, exp: 4102444800, role: "authenticated" }),
  ).toString("base64url");
  await page.addInitScript(
    ({ user, payload }) =>
      localStorage.setItem(
        "sb-caneflow-test-auth-token",
        JSON.stringify({
          access_token: `eyJhbGciOiJIUzI1NiJ9.${payload}.synthetic`,
          refresh_token: "synthetic-refresh",
          expires_at: 4102444800,
          token_type: "bearer",
          user: {
            id: user,
            email: "synthetic@example.invalid",
            aud: "authenticated",
            app_metadata: {},
            user_metadata: {},
            created_at: "2026-12-24T00:00:00Z",
          },
        }),
      ),
    { user, payload },
  );
  await page.route("https://caneflow-test.supabase.co/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.includes("/memberships"))
      return route.fulfill({
        json: [
          {
            company_id: company,
            role,
            companies: {
              id: company,
              name: "Synthetic company",
              environment: "development",
            },
          },
        ],
      });
    if (path.endsWith("/launch_snapshot"))
      return route.fulfill({ json: launch });
    if (path.endsWith("/business_snapshot"))
      return route.fulfill({ json: business });
    if (path.endsWith("/operation_snapshot"))
      return route.fulfill({ json: operation });
    if (path.endsWith("/launch_command")) {
      const c = route.request().postDataJSON().p_command;
      commands.push(c);
      if (c.action === "profile")
        launch.profile = { ...c, version: c.version + 1 };
      if (c.action === "reconciliation_save") {
        const i = launch.reconciliations.findIndex((r: any) => r.id === c.id);
        const r = {
          ...c,
          state: "draft",
          version: (c.version || 0) + 1,
          book_closing: null,
          book_changed: false,
        };
        if (i < 0) launch.reconciliations.push(r);
        else launch.reconciliations[i] = r;
      }
      if (c.action === "reconciliation_finalize") {
        const r = launch.reconciliations.find((r: any) => r.id === c.id);
        r.state = "finalized";
        r.book_closing = "100.0000";
        r.version++;
      }
      return route.fulfill({ json: c.id ?? company });
    }
    if (path.endsWith("/attachment_snapshot"))
      return route.fulfill({ json: attachments });
    if (path.endsWith("/attachment_command")) {
      const a = route.request().postDataJSON();
      let record = attachments.find((x) => x.id === a.p_id);
      if (!record) {
        record = {
          id: a.p_id,
          event_id: a.p_event,
          name: a.p_name,
          mime: a.p_mime,
          bytes: a.p_bytes,
          path: `${company}/${a.p_event}/${a.p_id}.pdf`,
          state: "pending",
        };
        attachments.push(record);
      }
      if (a.p_finish) record.state = "attached";
      return route.fulfill({ json: a.p_id });
    }
    if (path.includes("/storage/v1/object/")) {
      const key = path.split("caneflow-receipts/")[1];
      if (route.request().method() === "POST") {
        objects.set(key, route.request().postDataBuffer()!);
        return route.fulfill({ json: { Key: "caneflow-receipts/" + key } });
      }
      const blob = objects.get(key);
      if (!blob)
        return route.fulfill({
          status: 404,
          json: { message: "Object not found" },
        });
      return route.fulfill({
        contentType: "application/pdf",
        body: Buffer.from("%PDF"),
      });
    }
    if (path.endsWith("/company_export"))
      return route.fulfill({
        json: {
          format: "caneflow-company-v1",
          company_id: company,
          exported_at: "2026-12-27",
          tables: {
            receipt_attachments: [],
            companies: [{ id: company, name: "Synthetic company" }],
          },
        },
      });
    return route.fulfill({ json: [] });
  });
  return { launch, commands, attachments };
}
test("administrator saves company details without enabling production", async ({
  page,
}) => {
  const { commands } = await mock(page);
  await page.goto("/#/workspace?view=company");
  await page.getByLabel("Legal company name").fill("Synthetic SoCane Ltd");
  await page.getByLabel("Business address").fill("Synthetic address");
  await page.getByRole("button", { name: "Save company details" }).click();
  await expect(page.getByRole("status")).toContainText("Saved.");
  expect(commands.at(-1)).toMatchObject({
    action: "profile",
    legal_name: "Synthetic SoCane Ltd",
    tax_status: "unconfirmed",
  });
  await expect(
    page.getByText("Production posting remains locked.", { exact: false }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("finance matches and finalizes a bank statement then exports the record", async ({
  page,
}) => {
  await mock(page);
  await page.goto("/#/workspace?view=reconciliation");
  await page.getByRole("button", { name: "New statement" }).click();
  await page.getByLabel("Statement reference").fill("SYN-BANK-DEC");
  await page.getByLabel("Bank / mobile money account").selectOption("bank");
  await page.getByLabel("Opening balance GHS").fill("0");
  await page.getByLabel("Closing balance GHS").fill("100");
  await page.getByRole("button", { name: "Add statement row" }).click();
  await page.getByLabel("Row 1 description").fill("Synthetic deposit");
  await page.getByLabel("Row 1 amount").fill("100");
  await page
    .getByLabel("Row 1 ledger match")
    .selectOption("33333333-0000-4000-8000-000000000020");
  await page.getByRole("button", { name: "Save draft statement" }).click();
  await page.getByRole("button", { name: "Finalize SYN-BANK-DEC" }).click();
  await expect(
    page.getByRole("heading", { name: "SYN-BANK-DEC · finalized" }),
  ).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export SYN-BANK-DEC" }).click();
  expect((await download).suggestedFilename()).toBe(
    "caneflow-reconciliation.csv",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("finance attaches and downloads private evidence", async ({ page }) => {
  await mock(page);
  await page.goto("/#/workspace?view=evidence");
  await page
    .getByRole("combobox", { name: "Transaction", exact: true })
    .selectOption("expense");
  await page.getByLabel("Receipt file").setInputFiles({
    name: "synthetic-receipt.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF"),
  });
  await page.getByRole("button", { name: "Upload private receipt" }).click();
  await expect(page.getByRole("status")).toContainText("uploaded privately");
  const download = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Download synthetic-receipt.pdf" })
    .click();
  expect((await download).suggestedFilename()).toBe("synthetic-receipt.pdf");
});
test("administrator downloads an encrypted company backup", async ({
  page,
}) => {
  await mock(page);
  await page.goto("/#/workspace?view=recovery");
  await page
    .getByLabel("Backup passphrase", { exact: true })
    .fill("synthetic recovery password");
  await page
    .getByLabel("Confirm backup passphrase")
    .fill("synthetic recovery password");
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download encrypted backup" }).click();
  const download = await pending;
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const c of stream!) chunks.push(c);
  const encrypted = JSON.parse(Buffer.concat(chunks).toString());
  expect(encrypted.format).toBe("caneflow-encrypted-v1");
  const decrypted: any = await decryptBackup(
    encrypted,
    "synthetic recovery password",
  );
  expect(decrypted.company_id).toBe(company);
  await expect(page.getByRole("status")).toContainText(
    "Encrypted backup downloaded",
  );
});
test("sales role cannot open financial controls or company backups", async ({
  page,
}) => {
  await mock(page, "sales");
  for (const view of ["company", "reconciliation", "evidence", "recovery"]) {
    await page.goto("/#/workspace?view=" + view);
    await expect(
      page.getByRole("heading", { name: /access restricted/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Download encrypted backup" }),
    ).toHaveCount(0);
  }
});

test("finance resumes a pending upload after reload without duplicating its reservation", async ({
  page,
}) => {
  const { attachments } = await mock(page, "administrator", true);
  await page.goto("/#/workspace?view=evidence");
  await page.getByRole("button", { name: "Resume original.pdf" }).click();
  await page
    .getByLabel("Receipt file")
    .setInputFiles({
      name: "wrong.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF"),
    });
  await page.getByRole("button", { name: "Upload private receipt" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Choose the original file",
  );
  await page
    .getByLabel("Receipt file")
    .setInputFiles({
      name: "original.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF"),
    });
  await page.getByRole("button", { name: "Upload private receipt" }).click();
  await expect(page.getByRole("status")).toContainText("uploaded privately");
  expect(attachments).toHaveLength(1);
  expect(attachments[0].state).toBe("attached");
});
