// Standard authenticated encryption via Web Crypto. Passwords and plaintext stay in memory.
export interface EncryptedBackup {
  format: "caneflow-encrypted-v1";
  kdf: "PBKDF2-SHA256";
  iterations: 600000;
  cipher: "AES-256-GCM";
  salt: string;
  iv: string;
  data: string;
}
export function base64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192)
    s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}
export function unbase64(s: string) {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
async function derive(password: string, salt: Uint8Array, usage: KeyUsage[]) {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: salt as BufferSource,
      iterations: 600000,
      hash: "SHA-256",
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    usage,
  );
}
export async function encryptBackup(
  value: unknown,
  password: string,
): Promise<EncryptedBackup> {
  if (password.length < 16)
    throw new Error("Use a backup passphrase of at least 16 characters.");
  const salt = crypto.getRandomValues(new Uint8Array(16)),
    iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await derive(password, salt, ["encrypt"]);
  const data = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: new TextEncoder().encode("caneflow-encrypted-v1"),
    },
    key,
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return {
    format: "caneflow-encrypted-v1",
    kdf: "PBKDF2-SHA256",
    iterations: 600000,
    cipher: "AES-256-GCM",
    salt: base64(salt),
    iv: base64(iv),
    data: base64(new Uint8Array(data)),
  };
}
export async function decryptBackup(
  value: EncryptedBackup,
  password: string,
): Promise<unknown> {
  if (
    value.format !== "caneflow-encrypted-v1" ||
    value.kdf !== "PBKDF2-SHA256" ||
    value.iterations !== 600000 ||
    value.cipher !== "AES-256-GCM"
  )
    throw new Error("Unsupported backup format");
  const salt = unbase64(value.salt),
    iv = unbase64(value.iv);
  if (salt.length !== 16 || iv.length !== 12)
    throw new Error("Invalid backup header");
  const key = await derive(password, salt, ["decrypt"]);
  try {
    const decoded = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: iv as BufferSource,
        additionalData: new TextEncoder().encode("caneflow-encrypted-v1"),
      },
      key,
      unbase64(value.data) as BufferSource,
    );
    return JSON.parse(new TextDecoder().decode(decoded));
  } catch {
    throw new Error(
      "Backup could not be opened. Check the passphrase and file integrity.",
    );
  }
}
