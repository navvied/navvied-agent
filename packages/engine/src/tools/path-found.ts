import { existsSync } from "node:fs";
import { basename, extname, isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Repository } from "../repository.ts";
import { listFiles } from "./file-list.ts";
import { abs } from "./util.ts";

const NAMED_MOST = 5;
const LEAST_PARTS_OF_A_FULL_PATH = 2;

export interface Where { cwd: string; home?: string; repository?: Repository | undefined; signal: AbortSignal }
export interface PathFound { path?: string; note?: string; likely?: string[] }

const unquoted = (said: string): string => said.trim().replace(/^(["'`])(.*)\1$/s, "$2").trim();
const fromUrl = (said: string): string => { if (!/^file:\/\//i.test(said)) return said; try { return fileURLToPath(said); } catch { return said.replace(/^file:\/\//i, ""); } };
const asWritten = (said: string): string => fromUrl(unquoted(said));

const spellings = (said: string): string[] => {
  const plain = asWritten(said), slashed = sep === "/" ? plain.replaceAll("\\", "/") : plain;
  const bare = slashed.replace(/:\d+(?::\d+)?(?:-\d+)?$/, "");
  return [...new Set([plain, slashed, bare, bare.replace(/^@/, ""), bare.replace(/^@?[ab]\//, ""), bare.replace(/^@?\/+/, "")])].filter((s) => s && s !== said);
};

const partsOf = (path: string): string[] => path.replaceAll("\\", "/").toLowerCase().split("/").filter((p) => p && p !== "." && p !== "..");
const endsWithParts = (file: readonly string[], end: readonly string[]): boolean => end.length <= file.length && end.every((p, i) => file[file.length - end.length + i] === p);
const stemOf = (name: string): string => basename(name, extname(name)).toLowerCase();

export const pathForNew = (said: string, where: Where): PathFound | undefined => {
  const path = asWritten(said);
  return path && path !== said && !existsSync(abs(where.cwd, said, where.home)) ? { path } : undefined;
};

export async function pathFound(said: string, where: Where): Promise<PathFound | undefined> {
  if (!said || existsSync(abs(where.cwd, said, where.home))) return undefined;
  const ways = spellings(said), right = ways.map((w) => abs(where.cwd, w, where.home)).find((p) => existsSync(p));
  if (right) return { path: right };
  const wanted = ways.at(-1) ?? said, parts = partsOf(wanted);
  if (!parts.length) return undefined;
  const { files } = await listFiles(where.cwd, { hidden: false, signal: where.signal, repository: where.repository });
  const listed = files.map((f) => ({ f, parts: partsOf(f) }));
  const least = isAbsolute(asWritten(said)) ? Math.min(LEAST_PARTS_OF_A_FULL_PATH, parts.length) : 1;
  for (let from = 0; parts.length - from >= least; from++) {
    const same = listed.filter((x) => endsWithParts(x.parts, parts.slice(from)));
    if (same.length === 1 && from === 0) return { path: resolve(where.cwd, same[0]!.f), note: `[${said} is at ${same[0]!.f}]` };
    if (same.length === 1 && parts.length - from >= LEAST_PARTS_OF_A_FULL_PATH) return { path: resolve(where.cwd, same[0]!.f), note: `[${said} does not exist; this is ${same[0]!.f}]` };
    if (same.length) return { likely: same.slice(0, NAMED_MOST).map((x) => x.f) };
  }
  const stem = stemOf(parts.at(-1)!), near = listed.filter((x) => stemOf(x.f) === stem || (stem.length > 3 && stemOf(x.f).includes(stem))).slice(0, NAMED_MOST).map((x) => x.f);
  return near.length ? { likely: near } : undefined;
}
