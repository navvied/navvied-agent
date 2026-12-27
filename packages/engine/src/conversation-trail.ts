import { resolve } from "node:path";
import { projectRootOf } from "./instructions.ts";
import type { Paths } from "./rules.ts";
import { programName, shellView } from "./shell-scan.ts";
import { changesContent, fromOutsideName, reachesTheNetwork, writtenBy } from "./taint.ts";
import { readPaths } from "./tools/changed.ts";
import type { Message } from "./types.ts";
import { outsideProject } from "./where.ts";

const ONLY_SHOWS_ITS_WORDS: ReadonlySet<string> = new Set(["echo", "printf", "test", "[", "expr"]);
const EXPANSION_SIGNS = /[$`]/g;
const BACKSLASH = /\\/g;
const NOTHING = /(?!)/g;

const argsOf = (text: string): Record<string, unknown> => { try { const v: unknown = JSON.parse(text); return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}; } catch { return {}; } };

export class ConversationTrail {
  #upTo = 0;
  #outside = false;
  readonly #written = new Set<string>();
  readonly #root: string;

  constructor(private readonly cwd: string, private readonly paths: Paths, private readonly fromOutside: (tool: string) => boolean = fromOutsideName, seen = false) {
    this.#root = projectRootOf(cwd, paths.home);
    this.#outside = seen;
  }

  get outsideSeen(): boolean { return this.#outside; }

  noteOutside(): void { this.#outside = true; }

  wrote(file: string): boolean { return this.#written.has(resolve(this.cwd, file)); }

  catchUp(messages: readonly Message[]): void {
    if (messages.length < this.#upTo) this.#upTo = 0;
    for (const m of messages.slice(this.#upTo)) this.#take(m);
    this.#upTo = messages.length;
  }

  #away(path: string): boolean { return outsideProject(path, this.cwd, this.paths, [this.#root]); }

  #take(m: Message): void {
    if (m.role === "user" && m.outside) this.#outside = true;
    for (const call of m.toolCalls ?? []) this.noteCall(call.name, argsOf(call.arguments));
  }

  noteCall(name: string, args: Record<string, unknown>): void {
    for (const p of writtenBy(name, args, changesContent)) this.#written.add(resolve(this.cwd, p));
    if (this.fromOutside(name) || readPaths(name, args).some((p) => this.#away(p)) || (name === "Bash" && typeof args.command === "string" && this.#shellLeaves(args.command))) this.#outside = true;
  }

  #literal(word: string): string { return word.replace(EXPANSION_SIGNS, "_").replace(this.paths.sep === "/" ? BACKSLASH : NOTHING, "_"); }

  #shellLeaves(command: string): boolean {
    return shellView(command).cmds.some((c) => reachesTheNetwork(c) || c.words.slice(1).some((w, i) => {
      const expands = c.dyn[i + 1] === true;
      if (w.startsWith("-") || (expands && ONLY_SHOWS_ITS_WORDS.has(programName(c.words[0] ?? "")))) return false;
      return this.#away(expands ? w : this.#literal(w));
    }));
  }
}
