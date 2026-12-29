import { existsSync } from "node:fs";
import { extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { codeText } from "./names.ts";
import { Link, type Started } from "./link.ts";
import { type CodeServer, type Fault, type Place, broughtBy } from "./server.ts";

const ANSWER_MS = 30_000;
const START_MS = 60_000;
const QUIET_MS = 300;
const PUSHED_MS = 10_000;
const ERROR = 1;
const NOT_KNOWN = -32601;
const KINDS = ["", "file", "module", "namespace", "package", "class", "method", "property", "field", "constructor", "enum", "interface", "function", "variable", "constant", "string", "number", "boolean", "array", "object", "key", "null", "enum member", "struct", "event", "operator", "type parameter"];

interface At { line: number; character: number }
interface Range { start: At }
interface Diagnostic { range: Range; message: string; severity?: number; code?: unknown }
export interface Ways { pulls?: true; settings?: (section: string) => unknown; passesOver?: RegExp }
interface Named { name: string; kind: number; location?: { uri: string; range: Range }; selectionRange?: Range; range?: Range; children?: Named[] }

const samePath = (uri: string): string => { try { return fileURLToPath(uri); } catch { return uri; } };

export class LanguageServer implements CodeServer {
  readonly #link: Link;
  readonly #waiting = new Map<number, (body: unknown) => void>();
  readonly #versions = new Map<string, number>();
  readonly #shown = new Map<string, string>();
  readonly #pushed = new Map<string, { faults: Fault[]; at: number }>();
  readonly #heard = new Set<() => void>();
  readonly #ready: Promise<boolean>;
  #pulls = false;
  #next = 1;

  constructor(start: Started, root: string, private readonly ways: Ways = {}) {
    this.#link = new Link(start, true, { message: (m) => this.#take(m), ended: () => { for (const done of this.#waiting.values()) done(undefined); this.#waiting.clear(); for (const hear of this.#heard) hear(); } });
    this.#ready = this.#begin(pathToFileURL(root).href);
  }

  get alive(): boolean { return this.#link.alive; }
  close(): void { if (this.alive) { this.#link.send({ jsonrpc: "2.0", method: "exit" }); this.#link.close(); } }

  async faultsBy(file: string, before: string, after: string, near: readonly string[]): Promise<Fault[]> {
    if (!(await this.#ready)) return [];
    this.#catchUp(file);
    if (this.#pulls) for (const other of near) if (!this.#shown.has(other)) this.#show(other, codeText(other));
    const was = await this.#faultsOf(file, before, near);
    return broughtBy(was, await this.#faultsOf(file, after, near));
  }

  async named(name: string): Promise<Place[]> {
    if (!(await this.#ready)) return [];
    this.#catchUp();
    const found = (await this.#ask<Named[]>("workspace/symbol", { query: name })) ?? [];
    return found.filter((s) => s.location && s.name.replace(/\(.*$/, "") === name).map((s) => ({ file: samePath(s.location!.uri), line: s.location!.range.start.line + 1, name, kind: KINDS[s.kind] ?? "" }));
  }

  async uses(place: Place): Promise<Place[]> {
    if (!(await this.#ready)) return [];
    const lines = codeText(place.file).split("\n"), character = lines[place.line - 1]?.indexOf(place.name) ?? -1;
    if (character < 0) return [];
    this.#catchUp(place.file);
    this.#show(place.file, lines.join("\n"));
    const refs = (await this.#ask<{ uri: string; range: Range }[]>("textDocument/references", { textDocument: { uri: pathToFileURL(place.file).href }, position: { line: place.line - 1, character }, context: { includeDeclaration: true } })) ?? [];
    return refs.map((r) => { const file = samePath(r.uri), line = r.range.start.line; return { file, line: line + 1, name: lineOf(file, line), kind: "" }; });
  }

  async inside(file: string): Promise<Place[]> {
    if (!(await this.#ready)) return [];
    this.#show(file, codeText(file));
    const tree = (await this.#ask<Named[]>("textDocument/documentSymbol", { textDocument: { uri: pathToFileURL(file).href } })) ?? [], out: Place[] = [];
    const walk = (s: Named, under: string): void => {
      const name = under ? `${under}.${s.name}` : s.name, at = s.selectionRange ?? s.range ?? s.location?.range;
      out.push({ file, line: (at?.start.line ?? 0) + 1, name, kind: KINDS[s.kind] ?? "" });
      for (const c of s.children ?? []) walk(c, name);
    };
    for (const s of tree) walk(s, "");
    return out.sort((a, b) => a.line - b.line);
  }

  async #begin(rootUri: string): Promise<boolean> {
    const said = await this.#ask<{ capabilities?: { diagnosticProvider?: unknown } }>("initialize", {
      processId: process.pid, clientInfo: { name: "navvied" }, rootUri, workspaceFolders: [{ uri: rootUri, name: "project" }],
      capabilities: { textDocument: { synchronization: { didSave: true }, publishDiagnostics: { versionSupport: true }, diagnostic: {}, documentSymbol: { hierarchicalDocumentSymbolSupport: true }, references: {} }, workspace: { symbol: {}, configuration: true, workspaceFolders: true } },
    }, START_MS);
    if (!said) { this.#link.close(); return false; }
    this.#pulls = this.ways.pulls === true || said.capabilities?.diagnosticProvider !== undefined;
    this.#link.send({ jsonrpc: "2.0", method: "initialized", params: {} });
    return true;
  }

  #catchUp(changing?: string): void {
    for (const [file, shown] of [...this.#shown]) {
      if (file === changing) continue;
      if (!existsSync(file)) { this.#hide(file); continue; }
      const now = codeText(file);
      if (now !== shown) this.#show(file, now);
    }
  }

  #hide(file: string): void {
    const uri = pathToFileURL(file).href;
    this.#shown.delete(file);
    this.#versions.delete(uri);
    this.#pushed.delete(uri);
    this.#link.send({ jsonrpc: "2.0", method: "textDocument/didClose", params: { textDocument: { uri } } });
  }

  #show(file: string, text: string): void {
    const uri = pathToFileURL(file).href, version = (this.#versions.get(uri) ?? 0) + 1;
    this.#versions.set(uri, version);
    this.#shown.set(file, text);
    this.#link.send(version === 1
      ? { jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri, languageId: LANGUAGE[extname(file).toLowerCase()] ?? extname(file).slice(1), version, text } } }
      : { jsonrpc: "2.0", method: "textDocument/didChange", params: { textDocument: { uri, version }, contentChanges: [{ text }] } });
  }

  async #faultsOf(file: string, text: string, near: readonly string[]): Promise<Fault[]> {
    const from = Date.now(), uri = pathToFileURL(file).href;
    this.#show(file, text);
    if (this.#pulls) {
      const said = await Promise.all([file, ...near].map(async (path) => ({ path, items: (await this.#ask<{ items?: Diagnostic[] }>("textDocument/diagnostic", { textDocument: { uri: pathToFileURL(path).href } }))?.items })));
      if (said[0]!.items) return said.flatMap((x) => this.#kept(x.path, x.items ?? []));
    }
    await this.#quiet(uri, from);
    return [...this.#pushed.values()].flatMap((p) => p.faults);
  }

  #quiet(uri: string, from: number): Promise<void> {
    return new Promise((resolve) => {
      let calm: ReturnType<typeof setTimeout> | undefined;
      const end = (): void => { clearTimeout(calm); clearTimeout(most); this.#heard.delete(hear); resolve(); };
      const most = setTimeout(end, PUSHED_MS);
      const hear = (): void => { if (!this.alive) { end(); return; } if ((this.#pushed.get(uri)?.at ?? 0) >= from) { clearTimeout(calm); calm = setTimeout(end, QUIET_MS); } };
      this.#heard.add(hear);
      hear();
    });
  }

  #kept(file: string, list: readonly Diagnostic[]): Fault[] { return faultsFrom(file, list.filter((d) => !this.ways.passesOver?.test(String(d.code ?? "")))); }

  #take(m: Record<string, unknown>): void {
    if (typeof m.method === "string") {
      if (m.method === "textDocument/publishDiagnostics") {
        const p = m.params as { uri: string; diagnostics: Diagnostic[]; version?: number };
        if (p.version === undefined || p.version >= (this.#versions.get(p.uri) ?? 0)) this.#pushed.set(p.uri, { faults: this.#kept(samePath(p.uri), p.diagnostics), at: Date.now() });
        for (const hear of this.#heard) hear();
      }
      if (m.id !== undefined) this.#link.send(m.method === "workspace/configuration" ? { jsonrpc: "2.0", id: m.id, result: ((m.params as { items?: { section?: string }[] }).items ?? []).map((i) => this.ways.settings?.(i.section ?? "") ?? null) } : /registerCapability|workDoneProgress/.test(m.method) ? { jsonrpc: "2.0", id: m.id, result: null } : { jsonrpc: "2.0", id: m.id, error: { code: NOT_KNOWN, message: "not known here" } });
      return;
    }
    const done = this.#waiting.get(Number(m.id));
    this.#waiting.delete(Number(m.id));
    done?.(m.error ? undefined : m.result);
  }

  #ask<T>(method: string, params: object, ms = ANSWER_MS): Promise<T | undefined> {
    if (!this.alive) return Promise.resolve(undefined);
    const id = this.#next++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.#waiting.delete(id); this.#link.send({ jsonrpc: "2.0", method: "$/cancelRequest", params: { id } }); resolve(undefined); }, ms);
      timer.unref?.();
      this.#waiting.set(id, (body) => { clearTimeout(timer); resolve((body ?? undefined) as T | undefined); });
      this.#link.send({ jsonrpc: "2.0", id, method, params });
    });
  }
}

const LANGUAGE: Readonly<Record<string, string>> = { ".py": "python", ".pyi": "python", ".rs": "rust", ".go": "go", ".c": "c", ".h": "c", ".cc": "cpp", ".cpp": "cpp", ".hpp": "cpp" };
const faultsFrom = (file: string, list: readonly Diagnostic[]): Fault[] => list.filter((d) => (d.severity ?? ERROR) === ERROR).map((d) => ({ file, line: d.range.start.line + 1, text: d.message.split("\n")[0]! }));
const lineOf = (file: string, line: number): string => { try { return (codeText(file).split("\n")[line] ?? "").trim(); } catch { return ""; } };
