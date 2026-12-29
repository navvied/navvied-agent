import { type Mapped, type Shape, around, calledIn, isTest, mapOf, partsOf, shapeOf } from "./map.ts";
import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative, sep } from "node:path";
import type { EnvPolicy } from "../child-env.ts";
import { ChildEnv } from "../process-start.ts";
import type { Repository } from "../repository.ts";
import type { Sandbox } from "../sandbox/index.ts";
import { LanguageServer, type Ways } from "./language-server.ts";
import type { Started } from "./link.ts";
import { Names, codeText, definedIn, isCode, isNearEnough } from "./names.ts";
import { brokenForItsLanguage } from "./own-tools.ts";
import type { CodeServer, Fault, Place } from "./server.ts";
import { TypeScriptServer } from "./typescript.ts";

export type { Fault, Place } from "./server.ts";

export interface Reach { callers: (Place | undefined)[]; further: { from: Place; through: string }[]; calls: Place[] }
export type { Mapped } from "./map.ts";

const CALLERS_FOLLOWED = 8;
const CALLS_OTHERS = /func|method|def|fn|class|const|let|value|sub|proc|void/i;
const BRINGS_IN = /\b(?:import|from|require|use|include|using)\b/;
const NEEDS_NO_IMPORT = new Set([".go", ".java", ".kt", ".scala", ".cs", ".swift", ".php", ".rb", ".c", ".cc", ".cpp", ".h", ".hpp", ".lua", ".sh", ".ex", ".exs", ".dart"]);
const key = (p: Place): string => `${p.file}:${p.line}`;

export type CheckerKind = "python" | "typescript";
export interface CheckerSource { entry(kind: CheckerKind, tell: (said: string) => void): string | undefined; settled(): Promise<void> }

const TYPED = new Set([".ts", ".tsx", ".mts", ".cts"]);
const PYTHON = new Set([".py", ".pyi"]);
const NOT_THIS_CHANGE = /^report(?:Missing|Optional|Private|Unused|Unknown|Untyped)/;
const ENVIRONMENTS = [".venv", "venv", "env"];
const RELYING_MOST = 10;

const TYPESCRIPT = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const INSTALLED: readonly { for: ReadonlySet<string>; ways: readonly (readonly string[])[] }[] = [
  { for: new Set([".py", ".pyi"]), ways: [["pyright-langserver", "--stdio"], ["basedpyright-langserver", "--stdio"], ["ty", "server"], ["pylsp"]] },
  { for: new Set([".rs"]), ways: [["rust-analyzer"]] },
  { for: new Set([".go"]), ways: [["gopls"]] },
  { for: new Set([".c", ".h", ".cc", ".cpp", ".hpp"]), ways: [["clangd"]] },
];
const TYPESCRIPT_FLAGS = ["--disableAutomaticTypingAcquisition", "--suppressDiagnosticEvents"];
const WAIT_MS = 2_500;
const UNUSED_MS = 3 * 60_000;
const FAULTS_SHOWN = 8;

export interface CodeOptions { cwd: string; root?: string | undefined; sandbox: Sandbox; env?: EnvPolicy | undefined; trusted?: (() => boolean) | undefined; repository?: Repository | undefined; checkers?: CheckerSource | undefined; tell?: ((said: string) => void) | undefined; waitMs?: number | undefined; unusedMs?: number | undefined }

const plain = (path: string, cwd: string): string => { const r = relative(cwd, path); return r && !r.startsWith("..") ? r.split(sep).join("/") : path; };

export class CodeSense {
  readonly #servers = new Map<string, CodeServer | undefined>();
  #turn: Promise<unknown> = Promise.resolve();
  #late: string[] = [];
  #pending = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #closed = false;
  #seen: string | undefined;

  readonly #names: Names;
  readonly #closing = new AbortController();

  constructor(private readonly o: CodeOptions) { this.#names = new Names({ cwd: o.cwd, repository: o.repository }); }

  knows(file: string): boolean { return isCode(file); }

  saw(file: string): void { if (isCode(file)) this.#seen = file; }

  async changed(file: string, before: string, after: string): Promise<string> {
    if (before === after || !isCode(file)) return "";
    this.#seen = file;
    this.#pending++;
    const found = this.#inTurn(() => this.#judged(file, before, after)).catch(() => "").finally(() => { this.#pending--; });
    let waited = false;
    const said = await Promise.race([found, new Promise<undefined>((done) => { const t = setTimeout(() => { waited = true; done(undefined); }, this.o.waitMs ?? WAIT_MS); void found.then(() => clearTimeout(t)); })]);
    if (waited) void found.then((text) => { if (text) this.#late.push(text); });
    return said ?? "";
  }

  async #judged(file: string, before: string, after: string): Promise<string> {
    const server = this.#serverFor(file), whole = server instanceof TypeScriptServer && TYPED.has(extname(file).toLowerCase());
    const broken = whole ? "" : await brokenForItsLanguage(file, before, after);
    if (broken) return broken;
    const near = server instanceof LanguageServer ? await this.#names.relying(file, RELYING_MOST, this.#closing.signal) : [];
    const [known, left] = await Promise.all([server?.faultsBy(file, before, after, near) ?? [], whole ? [] : this.#names.leftBehind(file, before, after, this.#closing.signal)]);
    const said = new Set(known.map((f) => `${f.file}:${f.line}`));
    return this.#told(known) + this.#leftBehind(file, left.filter((f) => !said.has(`${f.file}:${f.line}`)));
  }

  late(): string { const said = this.#late.join(""); this.#late = []; return said; }

  async settled(ms: number): Promise<void> { if (this.#pending) await Promise.race([this.#turn.catch(() => undefined), new Promise((done) => { setTimeout(done, ms).unref?.(); })]); }

  find(name: string): Promise<Place[]> { return this.#inTurn(async () => { if (this.#seen) await this.#serverFor(this.#seen)?.inside(this.#seen); const all = (await Promise.all(this.#running().map((s) => s.named(name)))).flat().filter((p) => this.#ours(p.file)); return all.length ? all : this.#names.named(name, this.#seen, this.#closing.signal); }); }
  async usesOf(places: readonly Place[]): Promise<Place[][]> {
    const known = await this.#knownUses(places), left = places.filter((_, i) => !known[i]!.length), named = await this.#inTurn(() => this.#names.usesOf(left, this.#closing.signal));
    return places.map((p, i) => (known[i]!.length ? known[i]! : named[left.indexOf(p)]!));
  }

  #knownUses(places: readonly Place[]): Promise<Place[][]> {
    return this.#inTurn(async () => { const out: Place[][] = []; for (const p of places) out.push((await this.#serverFor(p.file)?.uses(p) ?? []).filter((u) => this.#ours(u.file))); return out; });
  }

  overview(folder: string): Promise<Mapped[]> { return this.#inTurn(async () => mapOf(await this.#names.textsIn(folder, this.#closing.signal), isNearEnough)); }

  async reach(place: Place, uses: readonly Place[]): Promise<Reach> {
    const held = new Map<string, Shape>();
    const of = (file: string): Shape => {
      const known = held.get(file), made = known ?? shapeOf(file, codeText(file));
      if (!known) held.set(file, made);
      return made;
    };
    const within = (u: Place, used: string): Place | undefined => around(of(u.file), u, used);
    const callers = uses.map((u) => within(u, place.name)), further: Reach["further"] = [], seen = new Set([key(place)]);
    const distinct = [...new Map(callers.flatMap((c) => (c && key(c) !== key(place) ? [[key(c), c] as const] : []))).values()].sort((a, b) => Number(isTest(a.file)) - Number(isTest(b.file))).slice(0, CALLERS_FOLLOWED);
    const alike = distinct.length ? await this.#inTurn(() => this.#names.namedAny(distinct.map((c) => c.name), place.file, this.#closing.signal)) : [];
    for (const c of distinct) seen.add(key(c));
    const known = await this.#knownUses(distinct), certain = distinct.filter((c, i) => !known[i]!.length && c.kind !== "method" && alike.filter((p) => p.name === c.name).length <= 1);
    const named = await this.#inTurn(() => this.#names.usesOf(certain, this.#closing.signal));
    for (const [i, c] of distinct.entries()) {
      for (const u of (known[i]!.length ? known[i]! : named[certain.indexOf(c)] ?? []).filter((u) => key(u) !== key(c))) { const from = within(u, c.name); if (from && !seen.has(key(from)) && !further.some((f) => key(f.from) === key(from))) further.push({ from, through: c.name }); }
    }
    further.sort((a, b) => Number(isTest(a.from.file)) - Number(isTest(b.from.file)));
    const shape = of(place.file), { lines, parts } = shape, calls: Place[] = [];
    if (CALLS_OTHERS.test(place.kind) || parts.some((p) => key(p) === key(place) && p.kind === "method")) {
      const free = NEEDS_NO_IMPORT.has(extname(place.file).toLowerCase()), names = calledIn(shape, place.line).filter((n) => n !== place.name), here = parts.filter((p) => names.includes(p.name));
      const away = names.filter((n) => !here.some((p) => p.name === n) && (free || lines.some((l) => BRINGS_IN.test(l) && l.includes(n))));
      const found = away.length ? await this.#inTurn(() => this.#names.namedAny(away, place.file, this.#closing.signal)) : [];
      calls.push(...here, ...away.flatMap((n) => { const all = found.filter((p) => p.name === n); return all.length === 1 ? all : []; }));
    }
    return { callers, further, calls: [...new Map(calls.map((p) => [p.name, p])).values()] };
  }

  inside(file: string): Promise<Place[]> { return this.#inTurn(async () => { const known = await this.#serverFor(file)?.inside(file) ?? []; return known.length ? known : partsOf(file, codeText(file)); }); }
  shown(place: Place): string { return `${plain(place.file, this.o.cwd)}:${place.line}`; }

  close(): void {
    this.#closed = true;
    this.#closing.abort();
    clearTimeout(this.#timer);
    for (const s of this.#servers.values()) s?.close();
    this.#servers.clear();
  }

  #running(): CodeServer[] { return [...this.#servers.values()].filter((s): s is CodeServer => s?.alive === true); }
  #ours(file: string): boolean { const r = relative(this.o.cwd, file); return !r.startsWith("..") && !r.split(sep).includes("node_modules"); }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    clearTimeout(this.#timer);
    const next = this.#turn.catch(() => undefined).then(work);
    this.#turn = next;
    void next.catch(() => undefined).then(() => { if (this.#turn === next && !this.#closed) this.#restWhenUnused(); });
    return next;
  }

  #restWhenUnused(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => { for (const s of this.#servers.values()) s?.close(); this.#servers.clear(); }, this.o.unusedMs ?? UNUSED_MS);
    this.#timer.unref?.();
  }

  #leftBehind(file: string, left: readonly Fault[]): string {
    if (!left.length) return "";
    const more = left.length - FAULTS_SHOWN;
    return `\nThis change took a name out of ${plain(file, this.o.cwd)} that is still used:\n${left.slice(0, FAULTS_SHOWN).map((f) => `${this.shown({ ...f, name: "", kind: "" })}: ${f.text}`).join("\n")}${more > 0 ? `\nand ${more} more` : ""}\nWhere it means the one you changed, change it too.`;
  }

  #told(faults: readonly Fault[]): string {
    if (!faults.length) return "";
    const more = faults.length - FAULTS_SHOWN;
    return `\nThis change brought ${faults.length === 1 ? "an error" : `${faults.length} errors`}:\n${faults.slice(0, FAULTS_SHOWN).map((f) => `${this.shown({ ...f, name: "", kind: "" })}: ${f.text}`).join("\n")}${more > 0 ? `\nand ${more} more` : ""}\nFix ${faults.length === 1 ? "it" : "them"} before you go on.`;
  }

  #kindOf(file: string): { key: string; argv: string[]; typescript?: true; own?: true; ways?: Ways } | undefined {
    const ext = extname(file).toLowerCase();
    if (TYPESCRIPT.has(ext)) {
      for (let dir = dirname(file); ; dir = dirname(dir)) {
        const server = join(dir, "node_modules", "typescript", "lib", "tsserver.js");
        if (existsSync(server)) return { key: server, argv: [process.execPath, server, ...TYPESCRIPT_FLAGS], typescript: true };
        if (dir === this.o.cwd || dir === dirname(dir) || !this.#ours(dir)) break;
      }
      const fetched = TYPED.has(ext) ? this.#fetched("typescript") : undefined;
      return fetched ? { key: fetched, argv: [process.execPath, fetched, ...TYPESCRIPT_FLAGS], typescript: true } : undefined;
    }
    for (const way of INSTALLED.find((l) => l.for.has(ext))?.ways ?? []) {
      const program = Bun.which(way[0]!, { PATH: process.env.PATH ?? "" });
      if (program) return { key: way[0]!, argv: [program, ...way.slice(1)], ...(PYTHON.has(ext) ? { ways: this.#pythonWays() } : {}) };
    }
    const fetched = PYTHON.has(ext) ? this.#fetched("python") : undefined;
    return fetched ? { key: fetched, argv: [process.execPath, fetched, "--stdio"], own: true, ways: this.#pythonWays() } : undefined;
  }

  #fetched(kind: CheckerKind): string | undefined { return this.o.checkers?.entry(kind, (said) => this.o.tell?.(said)); }

  #pythonWays(): Ways {
    const pythonPath = ENVIRONMENTS.flatMap((d) => [join(this.o.cwd, d, "bin", "python"), join(this.o.cwd, d, "Scripts", "python.exe")]).find((p) => existsSync(p));
    return { pulls: true, passesOver: NOT_THIS_CHANGE, settings: (section) => (section === "python" ? { ...(pythonPath ? { pythonPath } : {}), analysis: { diagnosticMode: "openFilesOnly", typeCheckingMode: "basic" } } : {}) };
  }

  #serverFor(file: string): CodeServer | undefined {
    const kind = this.#closed ? undefined : this.#kindOf(file);
    if (!kind) return undefined;
    if (this.#servers.has(kind.key)) return this.#servers.get(kind.key)?.alive ? this.#servers.get(kind.key) : undefined;
    const start = this.#start(kind.argv, kind.typescript === true || kind.own === true), server = start && (kind.typescript ? new TypeScriptServer(start) : new LanguageServer(start, this.o.cwd, kind.ways));
    this.#servers.set(kind.key, server);
    return server;
  }

  #start(argv: string[], ownRuntime: boolean): Started | undefined {
    const launch = this.o.sandbox.confine(argv, { root: this.o.root ?? this.o.cwd, cwd: this.o.cwd });
    if (!launch.confined && !this.o.trusted?.()) return undefined;
    const env = ChildEnv.scrubbed(process.env, this.o.env);
    return { argv: launch.confined ? launch.argv : argv, cwd: this.o.cwd, env: ownRuntime ? env.with({ BUN_BE_BUN: "1" }) : env, ...(launch.confined ? { hand: launch } : {}) };
  }
}
