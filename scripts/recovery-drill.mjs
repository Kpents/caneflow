// PowerShell 7: Read-Host -MaskInput 'Backup passphrase' | npm run recovery:drill -- /absolute/path/backup.caneflow
// Reads the passphrase from standard input; never use password arguments or environment variables.
import { readFile, readdir } from "node:fs/promises";
import { createInterface } from "node:readline";
import { PGlite } from "@electric-sql/pglite";
import { restoreCompany, verifyManifest } from "./recovery-core.mjs";
import { webcrypto } from "node:crypto";
const path = process.argv[2];
if (!path) throw new Error("Supply an encrypted .caneflow backup path.");
const text = await readFile(path, "utf8");
if (text.length > 100 * 1024 * 1024)
  throw new Error("Backup exceeds browser export limit");
const header = JSON.parse(text);
if (
  header.format !== "caneflow-encrypted-v1" ||
  header.kdf !== "PBKDF2-SHA256" ||
  header.iterations !== 600000 ||
  header.cipher !== "AES-256-GCM"
)
  throw new Error("Unsupported encrypted format");
// Use an external masked prompt; embedded PostgreSQL must not inherit an active TTY reader.
if (process.stdin.isTTY)
  throw new Error(
    "Pipe the passphrase from a masked prompt. PowerShell: Read-Host -MaskInput 'Backup passphrase' | npm run recovery:drill -- <backup.caneflow>",
  );
let passphrase = await new Promise((resolve, reject) => {
  const chunks = [];
  let length = 0;
  process.stdin.on("data", (chunk) => {
    length += chunk.length;
    if (length > 4 * 1024 * 1024) {
      reject(new Error("Passphrase input too large"));
      process.stdin.destroy();
      return;
    }
    chunks.push(chunk);
  });
  process.stdin.once("error", reject);
  process.stdin.once("end", () => {
    const buffer = Buffer.concat(chunks);
    const value = buffer.toString("utf8").replace(/\r?\n$/, "");
    buffer.fill(0);
    if (value.length < 16 || value.includes("\n") || value.includes("\r")) {
      reject(
        new Error(
          "Supply one backup passphrase line of at least 16 characters",
        ),
      );
      return;
    }
    resolve(value);
  });
});
const material = await webcrypto.subtle.importKey(
  "raw",
  new TextEncoder().encode(passphrase),
  "PBKDF2",
  false,
  ["deriveKey"],
);
const salt = Buffer.from(header.salt, "base64"),
  iv = Buffer.from(header.iv, "base64");
if (salt.length !== 16 || iv.length !== 12)
  throw new Error("Invalid backup header");
const key = await webcrypto.subtle.deriveKey(
  { name: "PBKDF2", salt, iterations: 600000, hash: "SHA-256" },
  material,
  { name: "AES-GCM", length: 256 },
  false,
  ["decrypt"],
);
passphrase = "";
let backup;
try {
  const clear = await webcrypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: new TextEncoder().encode("caneflow-encrypted-v1"),
    },
    key,
    Buffer.from(header.data, "base64"),
  );
  backup = JSON.parse(new TextDecoder().decode(clear));
} catch {
  throw new Error(
    "Cannot decrypt backup. Check passphrase and file integrity.",
  );
}
verifyManifest(backup);
const db = new PGlite();
try {
  await db.exec(
    `create role anon;create role authenticated;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth,public to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb);alter table storage.objects enable row level security;`,
  );
  for (const f of (await readdir("supabase/migrations"))
    .filter((x) => x.endsWith(".sql"))
    .sort())
    await db.exec(await readFile("supabase/migrations/" + f, "utf8"));
  const actors = new Set(
    [
      ...backup.tables.journals.map((x) => x.posted_by),
      ...backup.tables.audit_events.map((x) => x.actor_id),
      ...backup.tables.receipt_attachments.map((x) => x.created_by),
      ...backup.tables.bank_reconciliations.map((x) => x.finalized_by),
    ].filter(Boolean),
  );
  for (const actor of actors)
    await db.query("insert into auth.users(id) values($1)", [actor]);
  const result = await restoreCompany(db, backup);
  console.log(
    JSON.stringify(
      {
        status:
          "Logical company recovery completed in temporary isolated database",
        ...result,
      },
      null,
      2,
    ),
  );
  if (!result.inventoryReconciled) process.exitCode = 2;
} finally {
  await db.close();
}
