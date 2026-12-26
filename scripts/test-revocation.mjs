import { readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
const cfg = JSON.parse(await readFile(process.argv[2], "utf8"));
if (!cfg.allowSyntheticWrites)
  throw new Error("Approved synthetic fixture required.");
const user = cfg.users.find((u) => u.label === "administrator");
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const existing = createClient(cfg.url, cfg.key, options);
assert.equal(
  (
    await existing.auth.signInWithPassword({
      email: user.email,
      password: user.password,
    })
  ).error,
  null,
);
console.log(
  "Synthetic session ready. Revoke the approved fixture memberships and disable its test users, then press Enter.",
);
await new Promise((resolve) => process.stdin.once("data", resolve));
process.stdin.pause();
const result = await existing.rpc("accounting_snapshot", {
  p_company: cfg.company_id,
});
assert.ok(
  result.error,
  "Old session retained finance access after membership revocation",
);
const fresh = createClient(cfg.url, cfg.key, options);
assert.ok(
  (
    await fresh.auth.signInWithPassword({
      email: user.email,
      password: user.password,
    })
  ).error,
  "Disabled synthetic account could still sign in",
);
await existing.auth.signOut();
const report = {
  result: "passed",
  checks: [
    "Existing access token loses finance access after membership revocation",
    "Disabled synthetic account cannot start a new session",
  ],
};
await writeFile(
  "docs/revocation-validation.json",
  JSON.stringify(report, null, 2) + "\n",
);
console.log(JSON.stringify(report));
