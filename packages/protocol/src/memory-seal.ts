import { signTranscript, transcriptSignedBy, type Identity } from "./device-key.ts";
import { fromBase64Url, toBase64Url } from "./secure-channel.ts";

type Bytes = Uint8Array<ArrayBuffer>;

const AGREEMENT = { name: "ECDH", namedCurve: "P-256" } as const;
const NONCE_BYTES = 12;
const KEY_BYTES = 32;
const AGREEMENT_PURPOSE = "navvied memory agreement v1";
const ENVELOPE_PURPOSE = "navvied memory envelope v1";
const RECORD_PURPOSE = "navvied memory record v1";
const KEY_INFO = "navvied memory key v1";

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();
const words = (...parts: string[]): Bytes => enc.encode(JSON.stringify(parts));
const random = (n: number): Bytes => globalThis.crypto.getRandomValues(new Uint8Array(n));

export interface AgreementKey { publicKey: string; privateKey: CryptoKey }
export interface Envelope { from: string; to: string; eph: string; sealed: string; sig: string }

const rawOf = async (key: CryptoKey): Promise<string> => toBase64Url(new Uint8Array(await subtle().exportKey("raw", key)));

export async function newAgreementKey(): Promise<{ key: AgreementKey; saved: string }> {
  const pair = await subtle().generateKey(AGREEMENT, true, ["deriveBits"]);
  return { key: { publicKey: await rawOf(pair.publicKey), privateKey: pair.privateKey }, saved: toBase64Url(new Uint8Array(await subtle().exportKey("pkcs8", pair.privateKey))) };
}

export async function importAgreementKey(saved: string): Promise<AgreementKey> {
  const privateKey = await subtle().importKey("pkcs8", fromBase64Url(saved), AGREEMENT, true, ["deriveBits"]);
  const { x, y } = await subtle().exportKey("jwk", privateKey);
  const point = new Uint8Array([4, ...fromBase64Url(x!), ...fromBase64Url(y!)]);
  return { publicKey: toBase64Url(point), privateKey: await subtle().importKey("pkcs8", fromBase64Url(saved), AGREEMENT, false, ["deriveBits"]) };
}

export const signAgreementKey = (identity: Identity, agreement: string, account: string): Promise<string> => signTranscript(identity, AGREEMENT_PURPOSE, account, identity.publicKey, agreement);
export const agreementKeySigned = (identity: string, agreement: string, account: string, signature: string): Promise<boolean> => transcriptSignedBy(identity, signature, AGREEMENT_PURPOSE, account, identity, agreement);

export const newMemoryKey = (): Bytes => random(KEY_BYTES);

async function wrappingKey(mine: CryptoKey, theirs: string, salt: Bytes): Promise<CryptoKey> {
  const peer = await subtle().importKey("raw", fromBase64Url(theirs), AGREEMENT, false, []);
  const shared = await subtle().deriveBits({ name: "ECDH", public: peer }, mine, 256);
  const base = await subtle().importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return subtle().deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode(KEY_INFO) }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const saltOf = async (account: string, from: string, to: string, eph: string): Promise<Bytes> => new Uint8Array(await subtle().digest("SHA-256", words(ENVELOPE_PURPOSE, account, from, to, eph)));

export async function wrapMemoryKey(memoryKey: Bytes, account: string, sender: Identity, recipient: string): Promise<Envelope> {
  const eph = await subtle().generateKey(AGREEMENT, false, ["deriveBits"]);
  const ephPublic = await rawOf(eph.publicKey);
  const key = await wrappingKey(eph.privateKey, recipient, await saltOf(account, sender.publicKey, recipient, ephPublic));
  const nonce = random(NONCE_BYTES);
  const body = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: nonce, additionalData: words(ENVELOPE_PURPOSE, account, sender.publicKey, recipient, ephPublic) }, key, memoryKey));
  const sealed = toBase64Url(new Uint8Array([...nonce, ...body]));
  return { from: sender.publicKey, to: recipient, eph: ephPublic, sealed, sig: await signTranscript(sender, ENVELOPE_PURPOSE, account, sender.publicKey, recipient, ephPublic, sealed) };
}

export async function unwrapMemoryKey(envelope: Envelope, account: string, mine: AgreementKey, trusted: ReadonlySet<string>): Promise<Bytes> {
  if (envelope.to !== mine.publicKey) throw new Error("this key was sealed for another computer");
  if (!trusted.has(envelope.from)) throw new Error("this key comes from a computer that is not trusted here");
  if (!await transcriptSignedBy(envelope.from, envelope.sig, ENVELOPE_PURPOSE, account, envelope.from, envelope.to, envelope.eph, envelope.sealed)) throw new Error("this key was not signed by the computer it names");
  const key = await wrappingKey(mine.privateKey, envelope.eph, await saltOf(account, envelope.from, envelope.to, envelope.eph));
  const raw = fromBase64Url(envelope.sealed);
  const plain = await subtle().decrypt({ name: "AES-GCM", iv: raw.slice(0, NONCE_BYTES), additionalData: words(ENVELOPE_PURPOSE, account, envelope.from, envelope.to, envelope.eph) }, key, raw.slice(NONCE_BYTES));
  return new Uint8Array(plain);
}

const recordKey = (memoryKey: Bytes, use: "encrypt" | "decrypt"): Promise<CryptoKey> => subtle().importKey("raw", memoryKey, "AES-GCM", false, [use]);

export async function sealRecord(memoryKey: Bytes, account: string, id: string, version: number, text: string): Promise<string> {
  const nonce = random(NONCE_BYTES);
  const body = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: nonce, additionalData: words(RECORD_PURPOSE, account, id, String(version)) }, await recordKey(memoryKey, "encrypt"), enc.encode(text)));
  return toBase64Url(new Uint8Array([...nonce, ...body]));
}

export async function openRecord(memoryKey: Bytes, account: string, id: string, version: number, sealed: string): Promise<string> {
  const raw = fromBase64Url(sealed);
  const plain = await subtle().decrypt({ name: "AES-GCM", iv: raw.slice(0, NONCE_BYTES), additionalData: words(RECORD_PURPOSE, account, id, String(version)) }, await recordKey(memoryKey, "decrypt"), raw.slice(NONCE_BYTES));
  return dec.decode(plain);
}
