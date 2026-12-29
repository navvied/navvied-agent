import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PAGE_CHANNEL_FILE, isPageFiles, isPageManifest, pageBundleName, pageSigned, type PageManifest } from "@navvied/protocol";
import { writeAtomically } from "@navvied/engine";
import { stateDir, type Env } from "./config.ts";
import { isOlder } from "./version-order.ts";
import { whyOf } from "./why.ts";

export const PAGE_CHANNEL_URL = "https://navvied.com/page";
export const PAGE_SIGNING_KEY = "BN9TTB0__M_pdLgL9nGp1X1O40Sq8-NI55e272cKVVGbebz_Hn1OrN2nbJbK04K2ZTJ2ERxAyfxG26J-DQMbqbk";
const KEPT_FILE = "page-channel.json";
const ASK_MS = 10_000;

export type Page = Readonly<Record<string, string>>;
export type PageTaken = "taken" | "same" | "too new" | "refused" | "unreachable";
interface Kept { manifest: PageManifest; files: Record<string, string> }
export interface PageChannel { env: Env; engine: string; fetch: typeof fetch; key?: string; logged?: (line: string) => void }

const sha256 = (text: string): string => new Bun.CryptoHasher("sha256").update(text).digest("hex");
const keptPath = (env: Env): string => join(stateDir(env), KEPT_FILE);
const CHANNEL_OFF = "off";
const baseOf = (env: Env): string | undefined => (env.NAVVIED_PAGE_CHANNEL === CHANNEL_OFF ? undefined : (env.NAVVIED_PAGE_CHANNEL ?? PAGE_CHANNEL_URL).replace(/\/+$/, ""));

async function holds(c: PageChannel, manifest: PageManifest, text: string): Promise<Record<string, string> | undefined> {
  if (sha256(text) !== manifest.bundle || isOlder(c.engine, manifest.needs) || !await pageSigned(c.key ?? PAGE_SIGNING_KEY, manifest)) return undefined;
  const files: unknown = JSON.parse(text);
  return isPageFiles(files) ? files : undefined;
}

export async function keptPage(c: PageChannel): Promise<Page | undefined> {
  try {
    const kept = JSON.parse(readFileSync(keptPath(c.env), "utf8")) as Partial<Kept>;
    return isPageManifest(kept.manifest) && kept.files ? await holds(c, kept.manifest, JSON.stringify(kept.files)) : undefined;
  } catch { return undefined; }
}

export async function takeNewestPage(c: PageChannel, current: string): Promise<{ said: PageTaken; page?: Page }> {
  const base = baseOf(c.env);
  if (!base) return { said: "unreachable" };
  const ask = (name: string): Promise<Response> => c.fetch(`${base}/${name}`, { signal: AbortSignal.timeout(ASK_MS) });
  let manifest: unknown;
  try { manifest = await (await ask(PAGE_CHANNEL_FILE)).json(); } catch (error) { c.logged?.(`the newest page could not be asked for: ${whyOf(error)}`); return { said: "unreachable" }; }
  if (!isPageManifest(manifest) || !await pageSigned(c.key ?? PAGE_SIGNING_KEY, manifest)) { c.logged?.("the page offered was not signed by navvied, so it was not used"); return { said: "refused" }; }
  if (isOlder(c.engine, manifest.needs)) return { said: "too new" };
  if (manifest.bundle === current) return { said: "same" };
  let text: string;
  try { text = await (await ask(pageBundleName(manifest.bundle))).text(); } catch (error) { c.logged?.(`the newest page could not be fetched: ${whyOf(error)}`); return { said: "unreachable" }; }
  const files = await holds(c, manifest, text).catch(() => undefined);
  if (!files) { c.logged?.("the page fetched does not match what navvied signed, so it was not used"); return { said: "refused" }; }
  writeAtomically(keptPath(c.env), JSON.stringify({ manifest, files } satisfies Kept), { mode: 0o600 });
  c.logged?.(`page ${manifest.bundle.slice(0, 12)} taken`);
  return { said: "taken", page: files };
}

export const pageVersion = (page: Page): string => sha256(JSON.stringify(page));
