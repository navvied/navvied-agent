import { LineSplitter } from "@navvied/protocol";
import type { Env } from "./config.ts";
import { realSystem, type System } from "./system.ts";
import { runInline } from "./tui/inline.ts";
import { Menu, Secret, workLines, type Chip, type Choice, type Frame, type Suggest, type Watch, type WorkContext } from "./tui/menu.ts";
import { Tui, type IdleKey } from "./tui/terminal.ts";
import { columnsOf } from "./tui/columns.ts";

export type { Chip, Choice, Frame, Watch, WorkContext } from "./tui/menu.ts";

export interface Dock {
  refresh(): void;
  clear(): void;
  release(): void;
}

export interface LineOptions {
  suggest?: Suggest;
  echo?: (line: string) => string | undefined;
  chips?: (text: string) => Chip[];
}

export interface IO {
  stdout: { write(text: string): void };
  stderr: { write(text: string): void };
  engineLog?: { write(text: string): void };
  stdin: AsyncIterable<string>;
  interactive: boolean;
  color: boolean;
  env: Env;
  onInterrupt(handler: () => void): () => void;
  lines(options?: LineOptions): AsyncIterable<string>;
  giveBack?(text: string): void;
  choose?(title: string, items: Choice[], initial?: number, frame?: Frame, watch?: Watch, closed?: AbortSignal): Promise<number | "back" | undefined>;
  secret?(prompt: string, frame?: Frame): Promise<string | "back" | undefined>;
  text?(title: string, initial?: string, frame?: Frame): Promise<string | "back" | undefined>;
  work?<T>(title: string, frame: Frame, task: (context: WorkContext) => Promise<T>): Promise<T | "back" | undefined>;
  keys?(handler: (key: IdleKey) => boolean | void): () => void;
  view?(title: string, source: () => string[]): Promise<void>;
  dock?(status: () => string): Dock | undefined;
  live?(lines: readonly string[]): void;
  prompt(text: string, placeholder?: string): void;
  system: System;
  fetch: typeof fetch;
  reach?(): Promise<{ port: number; token: string; pid?: number }>;
}

const MIN_ROWS = 8;

export function processIO(): IO {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const handlers = new Set<() => void>();
  const fire = (): void => { for (const h of [...handlers]) h(); };
  process.on("SIGINT", fire);
  const color = Boolean(process.stderr.isTTY) && process.env.NO_COLOR === undefined;
  let tui: Tui | undefined;
  const live = (): Tui | undefined => (tui?.active ? tui : undefined);

  const stdin = (async function* () {
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) yield chunk as string;
  })();
  const plainLines = (): AsyncIterable<string> => (async function* () {
    const split = new LineSplitter();
    for await (const c of stdin) yield* split.push(c);
    yield* split.flush();
  })();

  return {
    stdout: { write: (text) => { const t = live(); if (t) t.write(text); else process.stdout.write(text); } },
    stderr: { write: (text) => { const t = live(); if (t) t.write(text); else process.stderr.write(text); } },
    stdin,
    interactive,
    color,
    env: process.env,
    system: realSystem(process.env),
    fetch: globalThis.fetch,
    onInterrupt(handler) {
      handlers.add(handler);
      return () => { handlers.delete(handler); };
    },
    lines(options) {
      const t = live();
      if (!t) return plainLines();
      t.setSuggest(options?.suggest);
      t.setEcho(options?.echo);
      t.setChips(options?.chips);
      return t.lines();
    },
    choose: interactive ? (title, items, initial = 0, frame = {}, watch, closed) => {
      const t = live();
      if (t) return t.choose(title, items, initial, frame, watch, closed);
      const menu = new Menu(title, items, initial, color, frame);
      return runInline(process.stdin, process.stderr, (cols) => menu.lines(cols, Math.max(MIN_ROWS, (process.stderr.rows ?? 24) - 2)), (key) => {
        const outcome = menu.apply(key);
        if (!outcome) return undefined;
        return "done" in outcome ? outcome.done : "back" in outcome ? ("back" as const) : null;
      }, closed ? { signal: closed, value: null } : undefined).then((value) => value ?? undefined);
    } : undefined,
    text: interactive ? (title, initial = "", frame = {}) => {
      const t = live();
      if (t) return t.text(title, initial, frame);
      const field = new Secret(title, color, true, initial, frame);
      return runInline(process.stdin, process.stderr, (cols) => field.lines(cols), (key) => {
        const outcome = field.apply(key);
        if (!outcome) return undefined;
        return "done" in outcome ? outcome.done : "back" in outcome ? ("back" as const) : null;
      }).then((value) => value ?? undefined);
    } : undefined,
    secret: interactive ? (title, frame = {}) => {
      const t = live();
      if (t) return t.secret(title, frame);
      const secret = new Secret(title, color, false, "", frame);
      return runInline(process.stdin, process.stderr, (cols) => secret.lines(cols), (key) => {
        const outcome = secret.apply(key);
        if (!outcome) return undefined;
        return "done" in outcome ? outcome.done : "back" in outcome ? ("back" as const) : null;
      }).then((value) => value ?? undefined);
    } : undefined,
    work: interactive ? (async <T>(title: string, frame: Frame, task: (context: WorkContext) => Promise<T>) => {
      const t = live();
      if (t) return t.work(title, frame, task);
      process.stderr.write(`${workLines(title, frame, [], columnsOf(process.stderr), color).slice(0, -1).join("\n")}\n`);
      return task({ signal: new AbortController().signal, log: (line) => { process.stderr.write(`    ${line}\n`); } });
    }) as IO["work"] : undefined,
    keys: interactive ? (handler) => live()?.onIdleKey(handler) ?? (() => {}) : undefined,
    view: interactive ? (title, source) => live()?.view(title, source) ?? Promise.resolve() : undefined,
    dock(status) {
      if (!interactive || (process.stdout.rows ?? 0) < MIN_ROWS || process.env.TERM === "dumb") return undefined;
      tui ??= new Tui({ input: process.stdin, output: process.stdout, color, mouse: process.env.NAVVIED_NO_MOUSE === undefined });
      tui.onInterrupt(fire);
      tui.setStatus(status);
      tui.start();
      const t = tui;
      return { refresh: () => { t.refresh(); }, clear: () => { t.clearConversation(); }, release: () => { t.stop(); } };
    },
    giveBack(text) { live()?.giveBack(text); },
    live(lines) { live()?.setLive(lines); },
    prompt(text, placeholder = "") {
      const t = live();
      if (t) t.setPrompt(text, placeholder);
      else if (interactive) process.stderr.write(text);
    },
  };
}
