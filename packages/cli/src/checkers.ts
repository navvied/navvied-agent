import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { CheckerKind, CheckerSource } from "@navvied/engine";
import { extractArchive } from "./archive.ts";
import { localDir } from "./config.ts";
import { download } from "./download.ts";

type Env = Record<string, string | undefined>;
interface Pin { called: string; version: string; url: string; sha256: string; size: number; entry: readonly string[]; for: string }

export const CHECKERS_OFF = "off";
const REGISTRY = "https://registry.npmjs.org";
const LIMITS = { entries: 12_000, bytes: 120_000_000, entryBytes: 40_000_000, depth: 24 };
const MB = 1_000_000;

export const CHECKER_PINS: Readonly<Record<CheckerKind, Pin>> = {
  python: { called: "pyright", version: "1.1.414", url: `${REGISTRY}/pyright/-/pyright-1.1.414.tgz`, sha256: "bf5f473f6167c0d14175492c3263d783b4489a6956e1c06c18e15228e3a3fa42", size: 4_226_827, entry: ["package", "langserver.index.js"], for: "Python" },
  typescript: { called: "typescript", version: "6.0.3", url: `${REGISTRY}/typescript/-/typescript-6.0.3.tgz`, sha256: "33cd0ee1beaa8c9e9d15a9da836c62ddea4c34a42d7c2d349dbc80d94165d22a", size: 4_515_854, entry: ["package", "lib", "tsserver.js"], for: "TypeScript" },
};

const TRY_AGAIN_MS = 30 * 60_000;

interface Try { done: Promise<void>; at: number }
const tried = new Map<string, Try>();

export interface CheckersOptions { env: Env; fetchFn: typeof fetch; off?: boolean; pins?: Readonly<Record<CheckerKind, Pin>>; noted?: (what: string) => void; now?: () => number }

export function checkersFor(o: CheckersOptions): CheckerSource | undefined {
  if (o.off || o.env.NAVVIED_CHECKERS === CHECKERS_OFF) return undefined;
  const now = o.now ?? Date.now, pins = o.pins ?? CHECKER_PINS, root = join(localDir(o.env), "checkers");
  const home = (p: Pin): string => join(root, `${p.called}-${p.version}`), entry = (p: Pin): string => join(home(p), ...p.entry);
  const bring = async (p: Pin): Promise<void> => {
    mkdirSync(root, { recursive: true });
    const work = mkdtempSync(join(root, "coming-"));
    try {
      const archive = join(work, "archive.tgz"), got = await download(o.fetchFn, { url: p.url, dest: archive, sha256: p.sha256, size: p.size });
      if (!got.ok) { o.noted?.(`the ${p.for} checker was not fetched: ${got.why}`); return; }
      const into = join(work, "whole");
      mkdirSync(into);
      await extractArchive(archive, into, "tar.gz", LIMITS);
      if (!existsSync(join(into, ...p.entry))) { o.noted?.(`the ${p.for} checker is not what was expected`); return; }
      if (!existsSync(home(p))) renameSync(into, home(p));
      for (const other of readdirSync(root)) if (other.startsWith(`${p.called}-`) && join(root, other) !== home(p)) rmSync(join(root, other), { recursive: true, force: true });
    } catch (error) {
      o.noted?.(`the ${p.for} checker was not fetched: ${error instanceof Error ? error.message : String(error)}`);
    } finally { rmSync(work, { recursive: true, force: true }); }
  };
  return {
    entry(kind, tell) {
      const p = pins[kind], at = entry(p);
      if (existsSync(at)) return at;
      const before = tried.get(at);
      if (before && now() - before.at < TRY_AGAIN_MS) return undefined;
      if (!before) tell(`Getting the ${p.for} checker (${Math.max(1, Math.round(p.size / MB))} MB), once.`);
      tried.set(at, { done: before ? before.done.then(() => bring(p)) : bring(p), at: now() });
      return undefined;
    },
    settled: async () => { await Promise.all([...tried.values()].map((t) => t.done)); },
  };
}
