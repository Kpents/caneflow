import { it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recoveryTarget } from "./recovery-fixture";
import { encryptBackup } from "../src/lib/recovery/encryption";
it("restores an encrypted export through the real CLI and fails closed on a wrong passphrase", async () => {
  const admin = "55555555-0000-4000-8000-000000000010",
    company = "55555555-0000-4000-8000-000000000001",
    passphrase = " synthetic CLI recovery Å passphrase ";
  const db = await recoveryTarget([admin]);
  let backup: any;
  try {
    await db.query(
      "insert into public.companies(id,name) values($1,'Synthetic CLI verification')",
      [company],
    );
    await db.query(
      "insert into public.memberships values($1,$2,'administrator')",
      [company, admin],
    );
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
      admin,
    ]);
    backup = (
      await db.query<{ s: any }>("select public.company_export($1) s", [
        company,
      ])
    ).rows[0].s;
    backup.files = [];
  } finally {
    await db.close();
  }
  const dir = mkdtempSync(join(tmpdir(), "caneflow-recovery-cli-")),
    file = join(dir, "synthetic.caneflow");
  try {
    writeFileSync(
      file,
      JSON.stringify(await encryptBackup(backup, passphrase)),
    );
    const restored = spawnSync(
      process.execPath,
      ["scripts/recovery-drill.mjs", file],
      {
        input: passphrase + "\r\n",
        encoding: "utf8",
        timeout: 20000,
        maxBuffer: 1024 * 1024,
      },
    );
    expect(restored.error).toBeUndefined();
    expect(restored.status, restored.stderr).toBe(0);
    expect(JSON.parse(restored.stdout)).toMatchObject({
      counts: { companies: 1 },
      trialBalanceDifference: "0",
      inventoryReconciled: true,
    });
    expect(restored.stdout + restored.stderr).not.toContain(passphrase);
    const denied = spawnSync(
      process.execPath,
      ["scripts/recovery-drill.mjs", file],
      {
        input: "wrong synthetic passphrase\n",
        encoding: "utf8",
        timeout: 20000,
        maxBuffer: 1024 * 1024,
      },
    );
    expect(denied.status).not.toBe(0);
    expect(denied.stderr).toContain("Cannot decrypt backup");
    expect(denied.stdout + denied.stderr).not.toContain(
      "wrong synthetic passphrase",
    );
  } finally {
    unlinkSync(file);
    rmdirSync(dir);
  }
}, 40000);
