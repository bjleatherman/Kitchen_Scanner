import type { Env } from "./env";

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** A random 256-bit token, in hex. */
export const newToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));

export const newId = () => crypto.randomUUID().replaceAll("-", "");

export async function sha256(text: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

async function key(env: Env): Promise<CryptoKey> {
  if (!/^[0-9a-f]{64}$/i.test(env.TOKEN_KEY ?? "")) {
    throw new Error("TOKEN_KEY must be 64 hex characters. See docs/setup.md.");
  }
  const raw = Uint8Array.from(env.TOKEN_KEY!.match(/../g)!, (h) => parseInt(h, 16));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** Encrypts text so that it can only be read back for the same owner. */
export async function encrypt(env: Env, owner: string, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(owner) },
    await key(env),
    new TextEncoder().encode(text),
  );
  return `${b64(iv)}.${b64(new Uint8Array(data))}`;
}

export async function decrypt(env: Env, owner: string, stored: string): Promise<string> {
  const [iv, data] = stored.split(".");
  const text = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(iv!), additionalData: new TextEncoder().encode(owner) },
    await key(env),
    unb64(data!),
  );
  return new TextDecoder().decode(text);
}
