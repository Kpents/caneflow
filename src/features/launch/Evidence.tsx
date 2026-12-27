import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "../../components/ui/button";
import type { EvidenceConnection, Attachment } from "./evidence-api";
import type { OperationsConnection } from "../operations/api";
import type { OperationsState } from "../operations/model";
import "../operations/operations.css";
export default function Evidence({
  connection,
  operations,
}: {
  connection: EvidenceConnection;
  operations: OperationsConnection;
}) {
  const [attachments, setAttachments] = useState<Attachment[]>([]),
    [data, setData] = useState<OperationsState | null>(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [event, setEvent] = useState(""),
    [file, setFile] = useState<File | null>(null),
    [resume, setResume] = useState<Attachment | null>(null);
  const pending = useRef<{ id: string; event: string; file: File } | null>(
      null,
    ),
    input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let active = true;
    Promise.all([connection.list(), operations.read()])
      .then(([a, b]) => {
        if (active) {
          setAttachments(a);
          setData(b);
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [connection, operations]);
  async function upload(e: FormEvent) {
    e.preventDefault();
    if (!file || !event || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (
        resume &&
        (resume.event_id !== event ||
          resume.name !== file.name ||
          resume.mime !== file.type ||
          resume.bytes !== file.size)
      )
        throw new Error(
          "Choose the original file with the reserved name, type and size.",
        );
      if (resume) pending.current = { id: resume.id, event, file };
      else if (
        !pending.current ||
        pending.current.file !== file ||
        pending.current.event !== event
      )
        pending.current = { id: crypto.randomUUID(), event, file };
      await connection.upload(pending.current!.id, event, file);
      pending.current = null;
      setResume(null);
      setFile(null);
      if (input.current) input.current.value = "";
      setNotice("Receipt uploaded privately.");
      setAttachments(await connection.list());
    } catch (e) {
      setError(
        (e instanceof Error ? e.message : "Upload failed") +
          " Retry with the same file to finish the existing reservation.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function download(a: Attachment) {
    setBusy(true);
    setError("");
    try {
      const blob = await connection.download(a);
      const url = URL.createObjectURL(blob),
        link = document.createElement("a");
      link.href = url;
      link.download = a.name;
      link.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Download failed");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="operations">
      <div className="sales-title">
        <div>
          <p className="eyebrow">SOCANE · PRIVATE EVIDENCE</p>
          <h1>Receipts & attachments</h1>
          <p>Supporting files for purchases, expenses and supplier payments.</p>
        </div>
      </div>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <section className="panel sales-panel">
        <h2>Attach evidence</h2>
        <p>
          PDF, PNG or JPEG · maximum 5 MB each and 10 files per transaction.
          Files are private to company administrators and accountants. Original
          files cannot be overwritten. Check files before opening; automated
          malware scanning is not configured.
        </p>
        {resume && (
          <p>
            Resuming {resume.name}. Choose the original file; this completes the
            existing reservation after a reload.
          </p>
        )}
        <form onSubmit={upload}>
          <fieldset disabled={busy || !data}>
            <div className="ops-form-grid">
              <label>
                Transaction
                <select
                  required
                  value={event}
                  onChange={(e) => {
                    setEvent(e.target.value);
                    setResume(null);
                    pending.current = null;
                  }}
                >
                  <option value="">Choose a posted transaction</option>
                  {data?.events
                    .filter((e) =>
                      ["purchase", "expense", "payment"].includes(e.kind),
                    )
                    .map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.date} · {e.reference} · {e.kind}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Receipt file
                <input
                  ref={input}
                  type="file"
                  required
                  accept="application/pdf,image/png,image/jpeg"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
              </label>
            </div>
            <Button type="submit" disabled={busy || !file || !event}>
              Upload private receipt
            </Button>
          </fieldset>
        </form>
      </section>
      <section className="panel sales-panel">
        <h2>Saved evidence</h2>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Transaction</th>
                <th>File</th>
                <th>Size</th>
                <th>Status</th>
                <th>Download</th>
              </tr>
            </thead>
            <tbody>
              {attachments.map((a) => (
                <tr key={a.id}>
                  <td>
                    {data?.events.find((e) => e.id === a.event_id)?.reference ??
                      a.event_id}
                  </td>
                  <td>{a.name}</td>
                  <td>{(a.bytes / 1024).toFixed(1)} KB</td>
                  <td>{a.state}</td>
                  <td>
                    {a.state === "pending" && (
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          setResume(a);
                          setEvent(a.event_id);
                          setFile(null);
                          pending.current = null;
                          if (input.current) input.current.value = "";
                          setError("");
                          setNotice(
                            "Choose the original file, then upload to finish this reservation.",
                          );
                        }}
                      >
                        Resume {a.name}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      disabled={busy || a.state !== "attached"}
                      onClick={() => void download(a)}
                    >
                      Download {a.name}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!attachments.length && <p>No evidence files recorded.</p>}
      </section>
    </div>
  );
}
