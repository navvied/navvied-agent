import { existsSync } from "node:fs";
import { codeText } from "./names.ts";
import { Link, type Started } from "./link.ts";
import { type CodeServer, type Fault, type Place, broughtBy } from "./server.ts";

const IMPORTERS_MOST = 30;
const ANSWER_MS = 30_000;
const OPEN_MOST = 40;

interface Spot { line: number; offset: number }
interface Diagnostic { start: Spot; text: string; category: string }
interface Tree { text: string; kind: string; spans: { start: Spot }[]; childItems?: Tree[] }
interface Hit { file: string; start: Spot; name?: string; kind?: string; lineText?: string }
interface Answer { success?: boolean; body?: unknown }

const QUIET_KINDS: ReadonlySet<string> = new Set(["alias", "module", "script"]);

export class TypeScriptServer implements CodeServer {
  readonly #link: Link;
  readonly #waiting = new Map<number, (a: Answer) => void>();
  readonly #open = new Map<string, string>();
  #next = 1;

  constructor(start: Started) {
    this.#link = new Link(start, false, {
      message: (m) => { if (m.type !== "response") return; const seq = Number(m.request_seq), done = this.#waiting.get(seq); this.#waiting.delete(seq); done?.(m as Answer); },
      ended: () => { for (const done of this.#waiting.values()) done({ success: false }); this.#waiting.clear(); },
    });
  }

  get alive(): boolean { return this.#link.alive; }
  close(): void { this.#link.close(); }

  async faultsBy(file: string, before: string, after: string): Promise<Fault[]> {
    this.#catchUp(file);
    this.#hold(file, before);
    const files = [file, ...await this.#importers(file)], was = await this.#faults(files);
    this.#hold(file, after);
    const now = [...new Set([...files, ...await this.#importers(file)])];
    return broughtBy(was, await this.#faults(now));
  }

  async named(name: string): Promise<Place[]> {
    const file = [...this.#open.keys()].at(-1);
    if (!file) return [];
    this.#catchUp();
    const hits = (await this.#ask<Hit[]>("navto", { searchValue: name, file, maxResultCount: 200 })) ?? [];
    return hits.filter((h) => h.name === name && !QUIET_KINDS.has(h.kind ?? "")).map((h) => ({ file: h.file, line: h.start.line, name, kind: h.kind ?? "" }));
  }

  async uses(place: Place): Promise<Place[]> {
    this.look(place.file);
    const column = this.#line(place).search(new RegExp(`(?<![\\w$])${place.name.replace(/[$]/g, "\\$&")}(?![\\w$])`));
    if (column < 0) return [];
    const refs = (await this.#ask<{ refs: Hit[] }>("references", { file: place.file, line: place.line, offset: column + 1 }))?.refs ?? [];
    return refs.map((r) => ({ file: r.file, line: r.start.line, name: r.lineText?.trim() ?? place.name, kind: "" }));
  }

  async inside(file: string): Promise<Place[]> {
    this.look(file);
    const tree = await this.#ask<Tree>("navtree", { file }), out: Place[] = [];
    const walk = (t: Tree, under: string): void => {
      const name = under ? `${under}.${t.text}` : t.text;
      if (!QUIET_KINDS.has(t.kind)) out.push({ file, line: t.spans[0]?.start.line ?? 1, name, kind: t.kind });
      for (const c of t.childItems ?? []) walk(c, QUIET_KINDS.has(t.kind) ? under : name);
    };
    if (tree) walk(tree, "");
    return out.sort((a, b) => a.line - b.line);
  }

  look(file: string): void { this.#catchUp(); if (!this.#open.has(file)) this.#hold(file, codeText(file)); }

  #catchUp(changing?: string): void {
    for (const [file, held] of [...this.#open]) {
      if (file === changing) continue;
      if (!existsSync(file)) { this.#open.delete(file); void this.#ask("updateOpen", { closedFiles: [file] }); continue; }
      const now = codeText(file);
      if (now !== held) this.#send(file, now);
    }
  }

  #line(place: Place): string { return codeText(place.file).split("\n")[place.line - 1] ?? ""; }

  #hold(file: string, fileContent: string): void {
    this.#open.delete(file);
    this.#send(file, fileContent);
  }

  #send(file: string, fileContent: string): void {
    this.#open.set(file, fileContent);
    const closedFiles = this.#open.size > OPEN_MOST ? [...this.#open.keys()].slice(0, 1) : [];
    for (const old of closedFiles) this.#open.delete(old);
    void this.#ask("updateOpen", { openFiles: [{ file, fileContent }], closedFiles });
  }

  async #importers(file: string): Promise<string[]> {
    const refs = (await this.#ask<{ refs: Hit[] }>("fileReferences", { file }))?.refs ?? [];
    return [...new Set(refs.map((r) => r.file))].filter((f) => f !== file).slice(0, IMPORTERS_MOST);
  }

  async #faults(files: readonly string[]): Promise<Fault[]> {
    const all = await Promise.all(files.map(async (file) => ((await this.#ask<Diagnostic[]>("semanticDiagnosticsSync", { file })) ?? []).filter((d) => d.category === "error").map((d): Fault => ({ file, line: d.start.line, text: d.text }))));
    return all.flat();
  }

  #ask<T>(command: string, args: object): Promise<T | undefined> {
    if (!this.alive) return Promise.resolve(undefined);
    const seq = this.#next++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.#waiting.delete(seq); resolve(undefined); this.close(); }, ANSWER_MS);
      timer.unref?.();
      this.#waiting.set(seq, (a) => { clearTimeout(timer); resolve(a.success === false ? undefined : (a.body as T)); });
      this.#link.send({ seq, type: "request", command, arguments: args });
    });
  }
}
