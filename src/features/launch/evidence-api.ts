import type { SupabaseClient } from "@supabase/supabase-js";
export interface Attachment {
  id: string;
  event_id: string;
  name: string;
  mime: string;
  bytes: number;
  path: string;
  state: "pending" | "attached";
}
export function connectEvidence(client: SupabaseClient, company: string) {
  return {
    async list(): Promise<Attachment[]> {
      const { data, error } = await client.rpc("attachment_snapshot", {
        p_company: company,
      });
      if (error) throw new Error(error.message);
      return data;
    },
    async upload(id: string, event: string, file: File) {
      if (
        file.size < 1 ||
        file.size > 5242880 ||
        !["application/pdf", "image/png", "image/jpeg"].includes(file.type)
      )
        throw new Error("Use a PDF, PNG or JPEG file up to 5 MB.");
      const args = {
        p_company: company,
        p_id: id,
        p_event: event,
        p_name: file.name,
        p_mime: file.type,
        p_bytes: file.size,
        p_finish: false,
      };
      let result = await client.rpc("attachment_command", args);
      if (result.error) throw new Error(result.error.message);
      const path = `${company}/${event}/${id}.${file.type === "application/pdf" ? "pdf" : file.type === "image/png" ? "png" : "jpg"}`;
      const existing = await client.storage
        .from("caneflow-receipts")
        .download(path);
      if (existing.error) {
        const { error } = await client.storage
          .from("caneflow-receipts")
          .upload(path, file, {
            upsert: false,
            contentType: file.type,
            cacheControl: "0",
          });
        if (error) throw new Error(error.message);
      }
      result = await client.rpc("attachment_command", {
        ...args,
        p_finish: true,
      });
      if (result.error) throw new Error(result.error.message);
    },
    async download(a: Attachment) {
      const { data, error } = await client.storage
        .from("caneflow-receipts")
        .download(a.path);
      if (error) throw new Error(error.message);
      if (data.size !== a.bytes)
        throw new Error("File size differs from saved evidence metadata.");
      return data;
    },
  };
}
export type EvidenceConnection = ReturnType<typeof connectEvidence>;
