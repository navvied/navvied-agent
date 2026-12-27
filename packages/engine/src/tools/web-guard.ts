import type { Socket, SocketHandler } from "bun";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPublicKeyName, isSecretKeyName, lastKeyWord, secretInAddress, secretsNow } from "../redact.ts";
import { isPrivateHost } from "./hosts.ts";
import { whyUnreachedElseThrow } from "./web-errors.ts";

async function pinned(url: URL, init: RequestInit, addresses: readonly string[]): Promise<Response> {
  let last: unknown;
  const tried = addresses.slice(0, 4);
  for (const [i, address] of tried.entries()) {
    const at = new URL(url);
    at.hostname = address.includes(":") ? `[${address}]` : address;
    const headers = new Headers(init.headers);
    headers.set("host", url.host);
    const own = new AbortController();
    const timer = i < tried.length - 1 ? setTimeout(() => own.abort(), web.attemptMs) : undefined;
    const signal = init.signal ? AbortSignal.any([init.signal, own.signal]) : own.signal;
    try { const res = await fetch(at, { ...init, headers, signal, ...(url.protocol === "https:" ? { tls: { serverName: url.hostname } } : {}) } as RequestInit); clearTimeout(timer); return res; }
    catch (e) { clearTimeout(timer); last = e; if (own.signal.aborted && !init.signal?.aborted) continue; if (whyUnreachedElseThrow(e) !== "network") throw e; }
  }
  throw last;
}

export const web = {
  attemptMs: 5_000,
  fetch: (input: URL, init: RequestInit, pin: readonly string[] = []): Promise<Response> => (pin.length ? pinned(input, init, pin) : fetch(input, init)),
  addresses: async (host: string): Promise<string[]> => (await lookup(host, { all: true })).map((a) => a.address),
  dial: <D>(address: string, port: number, socket: SocketHandler<D>, data: D): Promise<Socket<D>> => Bun.connect<D>({ hostname: address, port, socket, data }),
};

const proxied = (url: URL): boolean => (url.protocol === "https:" ? ["HTTPS_PROXY", "https_proxy"] : ["HTTP_PROXY", "http_proxy"]).concat(["ALL_PROXY", "all_proxy"]).some((n) => process.env[n]);

const DECODE_DEPTH = 3;
const decodedOnce = (text: string): string => { try { return decodeURIComponent(text); } catch { return text; } };
function decoded(text: string): string {
  let out = text;
  for (let n = 0; n < DECODE_DEPTH; n++) { const next = decodedOnce(out); if (next === out) break; out = next; }
  return out;
}

const ANONYMOUS_USERS: ReadonlySet<string> = new Set(["anonymous", "ftp"]);
const SIGNING_PARAMETERS: ReadonlySet<string> = new Set([
  "x-amz-algorithm", "x-amz-credential", "x-amz-date", "x-amz-expires", "x-amz-signedheaders", "x-amz-signature", "x-amz-security-token",
  "x-goog-algorithm", "x-goog-credential", "x-goog-date", "x-goog-expires", "x-goog-signedheaders", "x-goog-signature",
]);
const STORAGE_HOST = /(?:^|\.)amazonaws\.com$|^(?:[\w.-]+\.)?storage\.googleapis\.com$/;
const NAMED_SECRET_WORDS: ReadonlySet<string> = new Set(["key", "token", "secret"]);
const NAMED_SECRET_MIN = 8;
const PLAIN_VALUE = /^(?:true|false|yes|no|on|off|null|none|-?\d+(?:\.\d+)?)$/i;
const passwordGiven = (url: URL): boolean => url.password !== "" && !ANONYMOUS_USERS.has(decoded(url.username));
const signingParameter = (url: URL, name: string): boolean => STORAGE_HOST.test(url.hostname) && SIGNING_PARAMETERS.has(name.toLowerCase());
const holds = (part: string, secrets: readonly string[]): boolean => secretInAddress(part, secrets) || secretInAddress(decoded(part), secrets);

const ACCESS_KEY_ID = /^(?:AKIA|ASIA)[0-9A-Z]{16}(?=\/|$)/;

function secretPair(name: string, value: string, secrets: readonly string[], depth = 0, signing = false): boolean {
  if (holds(name, secrets)) return true;
  if (value === "") return false;
  if (!signing && !isPublicKeyName(name)) {
    if (isSecretKeyName(name) && !PLAIN_VALUE.test(value)) return true;
    if (NAMED_SECRET_WORDS.has(lastKeyWord(name)) && value.length >= NAMED_SECRET_MIN) return true;
  }
  const checked = signing ? decoded(value).replace(ACCESS_KEY_ID, "") : value;
  if (holds(checked, secrets)) return true;
  const inner = decoded(value);
  if (depth >= DECODE_DEPTH || !inner.includes("=")) return false;
  return [...new URLSearchParams(inner.slice(inner.indexOf("?") + 1))].some(([n, v]) => secretPair(n, v, secrets, depth + 1));
}

const typedIn = (url: URL, secrets: readonly string[]): boolean => {
  const address = decoded(url.href), lower = address.toLowerCase();
  return secrets.some((s) => address.includes(s) || lower.includes(s.toLowerCase()));
};

function carriesSecret(url: URL, secrets: readonly string[]): boolean {
  if (passwordGiven(url) || typedIn(url, secrets)) return true;
  if ([...url.searchParams].some(([name, value]) => secretPair(name, value, secrets, 0, signingParameter(url, name)))) return true;
  return [url.hostname, url.username, ...url.pathname.split("/").filter(Boolean)].some((part) => holds(part, secrets));
}

export type Vetted = { refused: string } | { pin: string[] };

export async function vet(url: URL, allowPrivate: boolean, secrets: readonly string[] = secretsNow()): Promise<Vetted> {
  if (url.protocol !== "http:" && url.protocol !== "https:") return { refused: "only http(s) addresses can be fetched." };
  if (carriesSecret(url, secrets)) return { refused: "the address carries what looks like a key or a token, and secrets do not belong in addresses; it was not fetched." };
  if (allowPrivate) return { pin: [] };
  if (isPrivateHost(url.hostname)) return { refused: "fetching local or private network addresses is not allowed." };
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return { pin: [] };
  let found: string[];
  try { found = await web.addresses(host); } catch { return { refused: `the name ${host} could not be looked up, so it was not fetched.` }; }
  if (!found.length) return { refused: `the name ${host} could not be looked up, so it was not fetched.` };
  if (found.some((a) => isPrivateHost(a))) return { refused: `${host} points to a local or private network address, so it was not fetched.` };
  return { pin: proxied(url) ? [] : found };
}

export async function refusal(url: URL, allowPrivate: boolean, secrets: readonly string[] = secretsNow()): Promise<string | undefined> {
  const v = await vet(url, allowPrivate, secrets);
  return "refused" in v ? v.refused : undefined;
}
