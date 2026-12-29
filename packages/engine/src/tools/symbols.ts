import { statSync } from "node:fs";
import { basename, dirname, relative, sep } from "node:path";
import { isTest } from "../code/map.ts";
import type { CodeSense, Mapped, Place } from "../code/index.ts";
import type { ToolContext } from "../types.ts";
import { clip, firstLines } from "./util.ts";

const DEFINED_MOST = 5;
const SHOWN_MOST = 100;
const REACHED_MOST = 10;
const FILES_ONE_BY_ONE = 60;
const FOLDERS_MOST = 30;
const NAMES_OF_A_FILE = 8;
const NAMES_OF_A_FOLDER = 6;
const A_NAME = /[\p{L}_$][\p{L}\p{N}_$]*[?!]?/gu;

const counted = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;
const upTo = (all: readonly string[], most: number): string => `${all.slice(0, most).join(", ")}${all.length > most ? `, and ${all.length - most} more` : ""}`;

function mapShown(folder: string, files: readonly Mapped[]): string | undefined {
  if (!files.length) return undefined;
  const from = (f: string): string => relative(folder, f).split(sep).join("/"), total = files.reduce((n, f) => n + f.lines, 0);
  const head = `${counted(files.length, "code file")}, ${counted(total, "line")}. The names other files use most come first.`;
  if (files.length <= FILES_ONE_BY_ONE) return `${head}\n${files.toSorted((a, b) => from(a.file).localeCompare(from(b.file))).map((f) => `${from(f.file)} (${counted(f.lines, "line")})${f.names.length ? `: ${upTo(f.names.map((n) => n.name), NAMES_OF_A_FILE)}` : ""}`).join("\n")}`;
  const folders = new Map<string, Mapped[]>();
  for (const f of files) { const name = dirname(from(f.file)), held = folders.get(name); if (held) held.push(f); else folders.set(name, [f]); }
  const rows = [...folders].map(([name, held]) => ({ name, held, lines: held.reduce((n, f) => n + f.lines, 0) })).sort((a, b) => b.lines - a.lines);
  const shown = rows.slice(0, FOLDERS_MOST).sort((a, b) => a.name.localeCompare(b.name)).map((r) => {
    const names = r.held.flatMap((f) => f.names.filter((n) => n.relied > 0).map((n) => ({ ...n, file: basename(f.file) }))).sort((a, b) => b.relied - a.relied);
    return `${r.name === "." ? "(this folder)" : `${r.name}/`} (${counted(r.held.length, "file")}, ${counted(r.lines, "line")})${names.length ? `: ${upTo([...new Map(names.map((n) => [n.name, `${n.name} in ${n.file}`])).values()].slice(0, NAMES_OF_A_FOLDER), NAMES_OF_A_FOLDER)}` : ""}`;
  });
  return `${head}\n${shown.join("\n")}\n[${rows.length > FOLDERS_MOST ? `${rows.length - FOLDERS_MOST} smaller folders were not shown; ` : ""}give one of these folders as path for its files]`;
}

async function oneShown(d: Place, all: readonly Place[], followed: boolean, code: CodeSense): Promise<string> {
  const uses = all.filter((u) => !(u.file === d.file && u.line === d.line)), at = (p: Place): string => `${p.name} (${code.shown(p)})`;
  const { callers, further, calls } = followed ? await code.reach(d, uses.slice(0, SHOWN_MOST)) : { callers: [], further: [], calls: [] };
  const used = uses.map((u, i) => `${code.shown(u)}${callers[i] ? ` in ${callers[i]!.name}` : ""}: ${u.name.slice(0, 200)}`);
  return [
    `${d.kind} ${d.name}, defined at ${code.shown(d)}, ${uses.length ? `used in ${counted(uses.length, "place")}:` : "not used elsewhere"}`,
    ...used,
    ...(further.length ? [`Reached from: ${upTo(further.map((f) => `${at(f.from)} through ${f.through}`), REACHED_MOST)}`] : []),
    ...(calls.length ? [`Calls: ${upTo(calls.map(at), REACHED_MOST)}`] : []),
  ].join("\n");
}

export async function symbolSearch(said: string, path: string, ctx: ToolContext): Promise<string | undefined> {
  const code = ctx.code, file = statSync(path).isFile() ? path : undefined, name = said.replace(/\(.*$/, "").match(A_NAME)?.at(-1);
  if (!code || (file && !code.knows(file))) return undefined;
  if (!name) {
    if (!file) { const map = mapShown(path, await code.overview(path)); return map && clip(map); }
    const held = await code.inside(file);
    return held.length ? clip(firstLines(held.map((p) => `${String(p.line).padStart(6)}\t${p.kind} ${p.name}`).join("\n"), SHOWN_MOST, "names", "name one of them")) : undefined;
  }
  if (file) await code.inside(file);
  const defined = (await code.find(name)).sort((x, y) => Number(y.file === file) - Number(x.file === file) || Number(isTest(x.file)) - Number(isTest(y.file))).slice(0, DEFINED_MOST), parts: string[] = [];
  const uses = await code.usesOf(defined);
  for (const [i, d] of defined.entries()) parts.push(await oneShown(d, uses[i]!, i === 0, code));
  return parts.length ? clip(firstLines(parts.join("\n\n"), SHOWN_MOST, "places", "name the file in path")) : undefined;
}
