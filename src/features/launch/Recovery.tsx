import { useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Button } from "../../components/ui/button";
import { base64, encryptBackup } from "../../lib/recovery/encryption";
import type { EvidenceConnection } from "./evidence-api";
import "../operations/operations.css";
export default function Recovery({
  client,
  company,
  evidence,
}: {
  client: SupabaseClient;
  company: string;
  evidence: EvidenceConnection;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  async function backup(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget,
      values = new FormData(form),
      password = String(values.get("passphrase"));
    if (password !== values.get("confirm")) {
      setError("Backup passphrases do not match.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("Preparing a consistent company export…");
    try {
      const { data, error } = await client.rpc("company_export", {
        p_company: company,
      });
      if (error) throw new Error(error.message);
      const attachments = data.tables.receipt_attachments as {
        id: string;
        event_id: string;
        name: string;
        mime: string;
        bytes: number;
        path: string;
        state: "pending" | "attached";
      }[];
      if (attachments.some((a) => a.state !== "attached"))
        throw new Error(
          "Finish pending evidence uploads before making a complete backup.",
        );
      const files = [];
      let total = 0;
      for (const a of attachments) {
        total += a.bytes;
        if (total > 50 * 1024 * 1024)
          throw new Error(
            "This browser backup supports up to 50 MB of evidence. Arrange a managed storage backup.",
          );
        setNotice(
          `Including private evidence ${files.length + 1} of ${attachments.length}…`,
        );
        const blob = await evidence.download(a);
        files.push({
          path: a.path,
          mime: a.mime,
          data: base64(new Uint8Array(await blob.arrayBuffer())),
        });
      }
      setNotice("Encrypting your backup…");
      const encrypted = await encryptBackup({ ...data, files }, password),
        url = URL.createObjectURL(
          new Blob([JSON.stringify(encrypted)], { type: "application/json" }),
        ),
        a = document.createElement("a");
      a.href = url;
      a.download = `caneflow-${company}-${new Date().toISOString().slice(0, 10)}.caneflow`;
      a.click();
      URL.revokeObjectURL(url);
      form.reset();
      setNotice(
        "Encrypted backup downloaded. Store it separately from the passphrase and run the recovery drill before relying on it.",
      );
    } catch (e) {
      setNotice("");
      setError(e instanceof Error ? e.message : "Backup failed");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="operations">
      <div className="sales-title">
        <div>
          <p className="eyebrow">SOCANE · ADMINISTRATOR</p>
          <h1>Recovery & export</h1>
          <p>
            A portable encrypted copy of this company’s business records and
            evidence.
          </p>
        </div>
      </div>
      <section className="panel sales-panel">
        <h2>Download encrypted company backup</h2>
        <p>
          The database records are exported from one consistent snapshot.
          Completed evidence files are then downloaded from private storage and
          encrypted with your passphrase. A missing file stops the backup.
        </p>
        <p>
          This is a logical company backup. Supabase Auth users, memberships,
          server configuration and other companies are excluded. A full service
          recovery also requires your authentication and infrastructure recovery
          procedure.
        </p>
        <form onSubmit={backup}>
          <fieldset disabled={busy}>
            <div className="ops-form-grid">
              <label>
                Backup passphrase
                <input
                  type="password"
                  name="passphrase"
                  required
                  minLength={16}
                  autoComplete="new-password"
                />
              </label>
              <label>
                Confirm backup passphrase
                <input
                  type="password"
                  name="confirm"
                  required
                  minLength={16}
                  autoComplete="new-password"
                />
              </label>
            </div>
            <p>
              Use at least 16 characters. CaneFlow does not save this passphrase
              and cannot recover a forgotten one.
            </p>
            <Button type="submit" disabled={busy}>
              {busy ? "Preparing backup…" : "Download encrypted backup"}
            </Button>
          </fieldset>
        </form>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
      </section>
      <section className="panel sales-panel">
        <h2>Test recovery before launch</h2>
        <p>
          Ask the project maintainer to run the isolated recovery drill against
          your downloaded file. It restores company records into a temporary
          database, checks journal balance and stock controls, and verifies the
          evidence manifest. It does not change your workspace.
        </p>
        <p>
          Keep a recent backup in a separate secure location. Automated
          scheduled backups and a full hosted disaster recovery exercise still
          need to be arranged.
        </p>
      </section>
    </div>
  );
}
