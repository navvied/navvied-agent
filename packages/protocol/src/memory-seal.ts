import { signTranscript, transcriptSignedBy, type Identity } from "./device-key.ts";
import { fromBase64Url, toBase64Url } from "./secure-channel.ts";

type Bytes = Uint8Array<ArrayBuffer>;

const AGREEMENT = { name: "ECDH", namedCurve: "P-256" } as const;
const NONCE_BYTES = 12;
const KEY_BYTES = 32;
const AGREEMENT_PURPOSE = "navvied memory agreement v1";
const ENVELOPE_PURPOSE = "navvied memory ring v1";
const RECORD_PURPOSE = "navvied memory record v1";
const KEY_INFO = "navvied memory key v1";

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();
const words = (...parts: string[]): Bytes => enc.encode(JSON.stringify(parts));
const random = (n: number): Bytes => globalThis.crypto.getRandomValues(new Uint8Array(n));

export interface AgreementKey { publicKey: string; privateKey: CryptoKey }
export interface Envelope { from: string; to: string; eph: string; epoch: number; sealed: string; sig: string }

const rawOf = async (key: CryptoKey): Promise<string> => toBase64Url(new Uint8Array(await subtle().exportKey("raw", key)));

export async function newAgreementKey(): Promise<{ key: AgreementKey; saved: string }> {
  const pair = await subtle().generateKey(AGREEMENT, true, ["deriveBits"]);
  return { key: { publicKey: await rawOf(pair.publicKey), privateKey: pair.privateKey }, saved: toBase64Url(new Uint8Array(await subtle().exportKey("pkcs8", pair.privateKey))) };
}

export async function newSessionKey(): Promise<AgreementKey> {
  const pair = await subtle().generateKey(AGREEMENT, false, ["deriveBits"]);
  return { publicKey: await rawOf(pair.publicKey), privateKey: pair.privateKey };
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

export interface RingKey { epoch: number; key: string }
export type KeyRing = readonly RingKey[];

export const newestEpoch = (ring: KeyRing): number => ring.reduce((most, k) => Math.max(most, k.epoch), 0);
export const ringWith = (ring: KeyRing, key: Bytes = newMemoryKey()): KeyRing => [...ring, { epoch: newestEpoch(ring) + 1, key: toBase64Url(key) }];
export const ringAfter = (epoch: number): KeyRing => [{ epoch: epoch + 1, key: toBase64Url(newMemoryKey()) }];
export const oldestEpoch = (ring: KeyRing): number => ring.reduce((least, k) => Math.min(least, k.epoch), Number.MAX_SAFE_INTEGER);
const sameKey = (a: RingKey, b: RingKey): boolean => a.epoch === b.epoch && a.key === b.key;
export const ringsMerged = (mine: KeyRing, theirs: KeyRing): KeyRing => {
  const accepted = theirs.filter((k) => k.epoch === newestEpoch(theirs)).at(-1);
  const all = [...mine, ...theirs].filter((k, i, every) => every.findIndex((x) => sameKey(x, k)) === i && !(accepted && sameKey(k, accepted)));
  return accepted ? [...all, accepted] : all;
};
export const keysOfEpoch = (ring: KeyRing, epoch: number): Bytes[] => ring.filter((k) => k.epoch === epoch).map((k) => fromBase64Url(k.key));
export const writingKey = (ring: KeyRing): Bytes => fromBase64Url(ring.filter((k) => k.epoch === newestEpoch(ring)).at(-1)!.key);

const isRing = (v: unknown): v is RingKey[] => Array.isArray(v) && v.length > 0 && v.every((k) => typeof k === "object" && k !== null && Number.isSafeInteger((k as RingKey).epoch) && (k as RingKey).epoch > 0 && typeof (k as RingKey).key === "string" && fromBase64Url((k as RingKey).key).length === KEY_BYTES);

async function wrappingKey(mine: CryptoKey, theirs: string, salt: Bytes): Promise<CryptoKey> {
  const peer = await subtle().importKey("raw", fromBase64Url(theirs), AGREEMENT, false, []);
  const shared = await subtle().deriveBits({ name: "ECDH", public: peer }, mine, 256);
  const base = await subtle().importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return subtle().deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode(KEY_INFO) }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const envelopeWords = (account: string, from: string, to: string, eph: string, epoch: number): Bytes => words(ENVELOPE_PURPOSE, account, from, to, eph, String(epoch));
const saltOf = async (account: string, from: string, to: string, eph: string, epoch: number): Promise<Bytes> => new Uint8Array(await subtle().digest("SHA-256", envelopeWords(account, from, to, eph, epoch)));

export async function sealRing(ring: KeyRing, account: string, sender: Identity, recipient: string): Promise<Envelope> {
  const epoch = newestEpoch(ring);
  const eph = await subtle().generateKey(AGREEMENT, false, ["deriveBits"]);
  const ephPublic = await rawOf(eph.publicKey);
  const key = await wrappingKey(eph.privateKey, recipient, await saltOf(account, sender.publicKey, recipient, ephPublic, epoch));
  const nonce = random(NONCE_BYTES);
  const body = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: nonce, additionalData: envelopeWords(account, sender.publicKey, recipient, ephPublic, epoch) }, key, enc.encode(JSON.stringify(ring))));
  const sealed = toBase64Url(new Uint8Array([...nonce, ...body]));
  return { from: sender.publicKey, to: recipient, eph: ephPublic, epoch, sealed, sig: await signTranscript(sender, ENVELOPE_PURPOSE, account, sender.publicKey, recipient, ephPublic, String(epoch), sealed) };
}

export async function openRing(envelope: Envelope, account: string, mine: AgreementKey, trusted: ReadonlySet<string>): Promise<KeyRing> {
  if (envelope.to !== mine.publicKey) throw new Error("this key was sealed for another computer");
  if (!trusted.has(envelope.from)) throw new Error("this key comes from a computer that is not trusted here");
  if (!await transcriptSignedBy(envelope.from, envelope.sig, ENVELOPE_PURPOSE, account, envelope.from, envelope.to, envelope.eph, String(envelope.epoch), envelope.sealed)) throw new Error("this key was not signed by the computer it names");
  const key = await wrappingKey(mine.privateKey, envelope.eph, await saltOf(account, envelope.from, envelope.to, envelope.eph, envelope.epoch));
  const raw = fromBase64Url(envelope.sealed);
  const ring: unknown = JSON.parse(dec.decode(await subtle().decrypt({ name: "AES-GCM", iv: raw.slice(0, NONCE_BYTES), additionalData: envelopeWords(account, envelope.from, envelope.to, envelope.eph, envelope.epoch) }, key, raw.slice(NONCE_BYTES))));
  if (!isRing(ring) || newestEpoch(ring) !== envelope.epoch) throw new Error("this key ring is not whole");
  return ring;
}

const recordKey = (memoryKey: Bytes, use: "encrypt" | "decrypt"): Promise<CryptoKey> => subtle().importKey("raw", memoryKey, "AES-GCM", false, [use]);

const FIRST_EPOCH = 1;
const FORGOTTEN = "forgotten", KEPT = "kept";
export interface RecordPlace { id: string; version: number; epoch: number; deleted: boolean }
const recordWords = (account: string, p: RecordPlace): Bytes => (p.epoch === FIRST_EPOCH ? words(RECORD_PURPOSE, account, p.id, String(p.version)) : words(RECORD_PURPOSE, account, p.id, String(p.version), String(p.epoch), p.deleted ? FORGOTTEN : KEPT));

export async function sealRecord(memoryKey: Bytes, account: string, place: RecordPlace, text: string): Promise<string> {
  const nonce = random(NONCE_BYTES);
  const body = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: nonce, additionalData: recordWords(account, place) }, await recordKey(memoryKey, "encrypt"), enc.encode(place.deleted ? "" : text)));
  return toBase64Url(new Uint8Array([...nonce, ...body]));
}

export async function openRecord(memoryKey: Bytes, account: string, place: RecordPlace, sealed: string): Promise<string> {
  const raw = fromBase64Url(sealed);
  const text = dec.decode(await subtle().decrypt({ name: "AES-GCM", iv: raw.slice(0, NONCE_BYTES), additionalData: recordWords(account, place) }, await recordKey(memoryKey, "decrypt"), raw.slice(NONCE_BYTES)));
  if (place.deleted && text !== "") throw new Error("a forget carries no text");
  return text;
}

export async function openRecordIn(ring: KeyRing, account: string, place: RecordPlace, sealed: string): Promise<string | undefined> {
  for (const key of keysOfEpoch(ring, place.epoch)) {
    const text = await openRecord(key, account, place, sealed).catch(() => undefined);
    if (text !== undefined) return text;
  }
  return undefined;
}
