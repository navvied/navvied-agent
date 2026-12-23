import { fromBase64Url, readableCode, toBase64Url, type SealedLink } from "./secure-channel.ts";

type Bytes = Uint8Array<ArrayBuffer>;

const CURVE = "P-256";
const SIGNING = { name: "ECDSA", namedCurve: CURVE } as const;
const AGREEMENT = { name: "ECDH", namedCurve: CURVE } as const;
const SIGNATURE = { name: "ECDSA", hash: "SHA-256" } as const;
const COMPUTER_ID_CHARS = 32;
const UNCOMPRESSED_POINT = 4;
const MOST_HANDSHAKE_CHARS = 2048;
export const MOST_ADMITTED = 64;

const enc = new TextEncoder();
const dec = new TextDecoder();
const subtle = (): SubtleCrypto => globalThis.crypto.subtle;
const bytesOf = (text: string): Bytes => enc.encode(text);
const digest = async (bytes: Bytes): Promise<Bytes> => new Uint8Array(await subtle().digest("SHA-256", bytes));

export interface Identity {
  publicKey: string;
  privateKey: CryptoKey;
}

const rawOf = async (key: CryptoKey): Promise<string> => toBase64Url(new Uint8Array(await subtle().exportKey("raw", key)));

export async function newIdentity(saveable = false): Promise<Identity> {
  const pair = await subtle().generateKey(SIGNING, saveable, ["sign", "verify"]);
  return { publicKey: await rawOf(pair.publicKey), privateKey: pair.privateKey };
}

export const exportIdentity = async (identity: Identity): Promise<string> =>
  toBase64Url(new Uint8Array(await subtle().exportKey("pkcs8", identity.privateKey)));

const signingKeyOf = (saved: string, extractable: boolean): Promise<CryptoKey> => subtle().importKey("pkcs8", fromBase64Url(saved), SIGNING, extractable, ["sign"]);

export async function importIdentity(saved: string): Promise<Identity> {
  const { x, y } = await subtle().exportKey("jwk", await signingKeyOf(saved, true));
  const point = new Uint8Array([UNCOMPRESSED_POINT, ...fromBase64Url(x!), ...fromBase64Url(y!)]);
  return { publicKey: toBase64Url(point), privateKey: await signingKeyOf(saved, false) };
}

export const keyHashOf = async (publicKey: string): Promise<string> => toBase64Url(await digest(fromBase64Url(publicKey)));

export const computerIdOf = async (publicKey: string): Promise<string> => (await keyHashOf(publicKey)).slice(0, COMPUTER_ID_CHARS);

export async function isPublicKey(publicKey: string): Promise<boolean> {
  try { await subtle().importKey("raw", fromBase64Url(publicKey), SIGNING, false, ["verify"]); return true; } catch { return false; }
}

export const deviceCode = async (publicKey: string): Promise<string> => readableCode((await digest(bytesOf(`navvied device code ${publicKey}`))).subarray(0, 8));

const transcript = (...parts: string[]): Bytes => bytesOf(JSON.stringify(parts));

const sign = async (identity: Identity, text: Bytes): Promise<string> =>
  toBase64Url(new Uint8Array(await subtle().sign(SIGNATURE, identity.privateKey, text)));

export const signTranscript = (identity: Identity, ...parts: string[]): Promise<string> => sign(identity, transcript(...parts));
export const transcriptSignedBy = (publicKey: string, signature: string, ...parts: string[]): Promise<boolean> => signedBy(publicKey, signature, transcript(...parts));

async function signedBy(publicKey: string, signature: string, text: Bytes): Promise<boolean> {
  try {
    const key = await subtle().importKey("raw", fromBase64Url(publicKey), SIGNING, false, ["verify"]);
    return await subtle().verify(SIGNATURE, key, fromBase64Url(signature), text);
  } catch { return false; }
}

export interface RelayHello {
  nonce: string;
  role: "engine" | "client" | "watcher";
  channel: string;
}

const helloText = (hello: RelayHello): Bytes => transcript("navvied relay hello v2", hello.role, hello.channel, hello.nonce);

export const signRelayHello = (identity: Identity, hello: RelayHello): Promise<string> => sign(identity, helloText(hello));

export const relayHelloSigned = (publicKey: string, signature: string, hello: RelayHello): Promise<boolean> => signedBy(publicKey, signature, helloText(hello));

interface Invited {
  computer: string;
  invite: string;
}

const pairingText = (device: string, invited: Invited): Bytes => transcript("navvied pairing v2", invited.computer, invited.invite, device);

export const signPairing = (device: Identity, invited: Invited): Promise<string> => sign(device, pairingText(device.publicKey, invited));

export const pairingSigned = (device: string, signature: string, invited: Invited): Promise<boolean> => signedBy(device, signature, pairingText(device, invited));

const registrationText = async (computer: string, token: string): Promise<Bytes> =>
  transcript("navvied computer registration v2", computer, toBase64Url(await digest(bytesOf(token))));

export const signComputerRegistration = async (computer: Identity, token: string): Promise<string> => sign(computer, await registrationText(computer.publicKey, token));

export const computerRegistrationSigned = async (publicKey: string, proof: string, token: string): Promise<boolean> =>
  signedBy(publicKey, proof, await registrationText(publicKey, token));

interface Handshake { k: string; e: string; s: string }

const frameOf = (value: Handshake): string => toBase64Url(bytesOf(JSON.stringify(value)));

function readHandshake(frame: string): Handshake {
  try {
    if (frame.length > MOST_HANDSHAKE_CHARS) throw new Error("too long");
    const { k, e, s } = JSON.parse(dec.decode(fromBase64Url(frame))) as Partial<Handshake>;
    if (typeof k === "string" && typeof e === "string" && typeof s === "string") return { k, e, s };
  } catch { throw new Error("not a handshake"); }
  throw new Error("not a handshake");
}

export function isHandshake(frame: string): boolean {
  try { readHandshake(frame); return true; } catch { return false; }
}

async function freshHalf(): Promise<{ shown: string; privateKey: CryptoKey }> {
  const pair = await subtle().generateKey(AGREEMENT, false, ["deriveBits"]);
  return { shown: await rawOf(pair.publicKey), privateKey: pair.privateKey };
}

async function linkKey(mine: CryptoKey, theirs: string, agreed: Bytes): Promise<CryptoKey> {
  const peer = await subtle().importKey("raw", fromBase64Url(theirs), AGREEMENT, false, []);
  const shared = await subtle().deriveBits({ name: "ECDH", public: peer }, mine, 256);
  const base = await subtle().importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: await digest(agreed), info: bytesOf("navvied link v2 key") },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

const offerText = (channel: string, device: string, half: string): Bytes => transcript("navvied link offer v2", channel, device, half);

const answerText = (channel: string, offer: Handshake, computer: string, half: string): Bytes =>
  transcript("navvied link answer v2", channel, offer.k, offer.e, computer, half);

export async function offerLink(device: Identity, computer: string): Promise<{ frame: string; finish(answer: string): Promise<SealedLink> }> {
  const half = await freshHalf();
  const offer = { k: device.publicKey, e: half.shown, s: await sign(device, offerText(computer, device.publicKey, half.shown)) };
  return {
    frame: frameOf(offer),
    async finish(frame) {
      const answer = readHandshake(frame);
      if (await computerIdOf(answer.k).catch(() => "") !== computer) throw new Error("the answer is from another computer");
      const agreed = answerText(computer, offer, answer.k, answer.e);
      if (!await signedBy(answer.k, answer.s, agreed)) throw new Error("the answer is not signed for this connection");
      return { channel: computer, key: await linkKey(half.privateKey, answer.e, agreed) };
    },
  };
}

export async function answerLink(computer: Identity, frame: string, admits: (device: string) => boolean): Promise<{ frame: string; link: SealedLink; device: string }> {
  const offer = readHandshake(frame);
  const channel = await computerIdOf(computer.publicKey);
  if (!await signedBy(offer.k, offer.s, offerText(channel, offer.k, offer.e))) throw new Error("the offer is not signed for this computer");
  if (!admits(offer.k)) throw new Error("this device is not admitted");
  const half = await freshHalf();
  const agreed = answerText(channel, offer, computer.publicKey, half.shown);
  const key = await linkKey(half.privateKey, offer.e, agreed);
  return { frame: frameOf({ k: computer.publicKey, e: half.shown, s: await sign(computer, agreed) }), link: { channel, key }, device: offer.k };
}

export const inviteLink = (site: string, computer: string, invite: string): string => `${site.replace(/\/+$/, "")}/#relay=${computer}.${invite}`;

export function inviteFromLink(hash: string): { computer: string; invite: string } | undefined {
  const found = /(?:^|[#&])relay=([A-Za-z0-9_-]{32})\.([A-Za-z0-9_-]{100,400})(?=&|$)/.exec(hash);
  return found ? { computer: found[1]!, invite: found[2]! } : undefined;
}
