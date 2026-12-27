
type Bytes = Uint8Array<ArrayBuffer>;

const enc = new TextEncoder();
const dec = new TextDecoder();
const subtle = (): SubtleCrypto => globalThis.crypto.subtle;

export const MOST_WATCHED = 16;
const NONCE_BYTES = 12;
const SESSION_BYTES = 8;
const HEADER = SESSION_BYTES + 8;
const MAX_SESSIONS = 64;

export type Role = "engine" | "client";

export function toBase64Url(bytes: Bytes): string {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(text: string): Bytes {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error("not base64url");
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export interface SealedLink {
  channel: string;
  key: CryptoKey;
}

const be64 = (n: number): Bytes => { const out = new Uint8Array(8); new DataView(out.buffer).setBigUint64(0, BigInt(n)); return out; };
const readBe64 = (b: Bytes): number => Number(new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0));
const aad = (channel: string, from: Role): Bytes => enc.encode(`${from}:${channel}`);

export class Sealer {
  readonly #session = globalThis.crypto.getRandomValues(new Uint8Array(SESSION_BYTES));
  #seq = 0;
  constructor(private readonly link: SealedLink, private readonly from: Role) {}

  async seal(text: string): Promise<string> {
    const body = enc.encode(text);
    const plain = new Uint8Array(HEADER + body.length);
    plain.set(this.#session, 0);
    plain.set(be64(++this.#seq), SESSION_BYTES);
    plain.set(body, HEADER);
    const nonce = globalThis.crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
    const sealed = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad(this.link.channel, this.from) }, this.link.key, plain));
    const out = new Uint8Array(NONCE_BYTES + sealed.length);
    out.set(nonce, 0);
    out.set(sealed, NONCE_BYTES);
    return toBase64Url(out);
  }
}

export class Opener {
  readonly #last = new Map<string, number>();
  constructor(private readonly link: SealedLink, private readonly from: Role) {}

  async open(message: string): Promise<string> {
    let raw: Bytes;
    try { raw = fromBase64Url(message); } catch { throw new Error("not a sealed message"); }
    if (raw.length < NONCE_BYTES + HEADER + 16) throw new Error("not a sealed message");
    let plain: Bytes;
    try {
      plain = new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: raw.slice(0, NONCE_BYTES), additionalData: aad(this.link.channel, this.from) }, this.link.key, raw.slice(NONCE_BYTES)));
    } catch { throw new Error("could not open the message"); }
    const session = toBase64Url(plain.slice(0, SESSION_BYTES));
    const seq = readBe64(plain.slice(SESSION_BYTES, HEADER));
    if (seq <= (this.#last.get(session) ?? 0)) throw new Error("repeated or out of order message");
    this.#last.delete(session);
    this.#last.set(session, seq);
    if (this.#last.size > MAX_SESSIONS) this.#last.delete(this.#last.keys().next().value as string);
    return dec.decode(plain.slice(HEADER));
  }
}

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const READABLE_CODE = new RegExp(`^[${CODE_ALPHABET}]{4}-[${CODE_ALPHABET}]{4}$`);

export function readableCode(bytes: Uint8Array): string {
  const chars = Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]!);
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}
