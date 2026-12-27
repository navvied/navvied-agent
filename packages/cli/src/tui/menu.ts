import { paint } from "../render.ts";
import type { Key } from "./keys.ts";
import { clip, wrap } from "./wrap.ts";

export interface Choice { label: string; hint?: string; section?: string; subsection?: string }

export interface Frame {
  heading?: string[];
  notice?: string[];
  body?: string[];
  status?: string;
  actions?: { key: string; label: string; run(): void }[];
  numbered?: boolean;
}

export type MenuOutcome = { done: number } | { back: true } | { cancel: true } | undefined;

export const keyHints = (pairs: [string, string][], color: boolean): string =>
  pairs.map(([key, does]) => `${paint(color, "cyan", paint(color, "bold", key))} ${paint(color, "dim", does)}`).join("   ");

const FILTER_FROM = 12;

interface Look { heads: boolean; hints: boolean }
const LOOKS: readonly Look[] = [{ heads: true, hints: true }, { heads: false, hints: true }, { heads: false, hints: false }];

function bodyRows(body: string[] | undefined, cols: number, color: boolean): string[] {
  return body?.length ? ["", ...body.flatMap((line) => wrap(line, Math.max(20, cols - 6)).map((l) => `    ${paint(color, "dim", l)}`))] : [];
}

function noticeRows(notice: string[] | undefined, cols: number, color: boolean): string[] {
  return (notice ?? []).flatMap((line, n) => wrap(line, Math.max(20, cols - 6)).map((l, i) => `  ${n === 0 && i === 0 ? paint(color, "yellow", "●") : " "} ${l}`));
}

export class Menu {
  #at: number;
  #filter = "";

  constructor(readonly title: string, readonly items: Choice[], initial = 0, readonly color = true, readonly frame: Frame = {}) {
    this.#at = Math.min(Math.max(initial, 0), Math.max(0, items.length - 1));
  }

  get filtering(): boolean { return this.items.length > FILTER_FROM; }

  get selected(): number { return this.#at; }

  #visible(): number[] {
    const needle = this.#filter.toLowerCase();
    const matches = (it: Choice): boolean => [it.label, it.section, it.subsection].some((t) => t?.toLowerCase().includes(needle));
    return this.items.map((_, i) => i).filter((i) => !needle || matches(this.items[i]!));
  }

  apply(key: Key): MenuOutcome {
    const shown = this.#visible();
    const move = (step: number): void => {
      if (!shown.length) return;
      const pos = Math.max(0, shown.indexOf(this.#at));
      this.#at = shown[(pos + step + shown.length) % shown.length]!;
    };
    if (key.kind === "wheel") { move(key.direction === "up" ? -1 : 1); return undefined; }
    if (key.kind === "ctrl") {
      if (key.letter === "c" || key.letter === "d") return { cancel: true };
      if (key.letter === "p") move(-1);
      if (key.letter === "n") move(1);
      return undefined;
    }
    if (key.kind === "text") {
      if (this.filtering) { this.#filter += key.text; this.#fit(); return undefined; }
      if ((this.frame.numbered ?? true) && /^[1-9]$/.test(key.text) && Number(key.text) <= this.items.length) { this.#at = Number(key.text) - 1; return undefined; }
      if (key.text === "k") move(-1);
      if (key.text === "j") move(1);
      return undefined;
    }
    if (key.kind !== "key") return undefined;
    switch (key.name) {
      case "up": move(-1); return undefined;
      case "down": case "tab": move(1); return undefined;
      case "pageup": move(-8); return undefined;
      case "pagedown": move(8); return undefined;
      case "home": if (shown.length) this.#at = shown[0]!; return undefined;
      case "end": if (shown.length) this.#at = shown.at(-1)!; return undefined;
      case "enter": return shown.includes(this.#at) ? { done: this.#at } : undefined;
      case "escape": return this.#filter ? (this.#filter = "", this.#fit(), undefined) : { cancel: true };
      case "left": return { back: true };
      case "backspace":
        if (this.#filter) { this.#filter = this.#filter.slice(0, -1); this.#fit(); return undefined; }
        return { back: true };
      default: return undefined;
    }
  }

  #fit(): void {
    const shown = this.#visible();
    if (shown.length && !shown.includes(this.#at)) this.#at = shown[0]!;
  }

  lines(cols: number, maxRows: number): string[] {
    const c = this.color;
    const shown = this.#visible();
    const withHints = this.items.some((it) => it.hint);
    const notice = noticeRows(this.frame.notice, cols, c);
    const title = `  ${paint(c, "bold", this.title)}`;
    const header = [
      ...(this.frame.heading?.length ? [...this.frame.heading.map((l) => `  ${l}`), ""] : []),
      ...(notice.length ? [...notice, ""] : []),
      title,
      ...bodyRows(this.frame.body, cols, c),
      ...(this.filtering ? [`  ${paint(c, "dim", "Search")}  ${this.#filter || paint(c, "faint", "type to narrow the list")}`] : []),
      "",
    ];
    const footer = `  ${keyHints([["↑ ↓", "choose"], ["Enter", "confirm"], ["←", "back"], ["Esc", "cancel"]], c)}`;
    const full = maxRows - header.length - 2 >= 1;
    const room = full ? maxRows - header.length - 2 : 1;
    const numbered = (this.frame.numbered ?? true) && !this.filtering && this.items.length <= 9;
    const hintCols = Math.max(20, cols - 6 - (numbered ? 3 : 0));
    const headsOf = (item: Choice, prev: Choice | undefined, first: boolean): string[] => {
      const newSection = item.section !== undefined && (first || prev?.section !== item.section);
      const newSub = item.subsection !== undefined && (newSection || first || prev?.subsection !== item.subsection);
      return [...(newSection ? [...(first ? [] : [""]), `  ${paint(c, "cyan", item.section!)}`] : []), ...(newSub ? [`    ${paint(c, "dim", item.subsection!)}`] : [])];
    };
    const rowLines = (look: Look) => (i: number, prev: number | undefined): string[] => {
      const item = this.items[i]!;
      const on = i === this.#at;
      const label = numbered ? `${i + 1}  ${item.label}` : item.label;
      const wrapped = item.hint ? wrap(item.hint, hintCols) : [];
      const hintLine = wrapped.length > 1 ? `${wrap(item.hint!, hintCols - 1)[0]}…` : wrapped[0] ?? "";
      return [
        ...(look.heads ? headsOf(item, prev === undefined ? undefined : this.items[prev], prev === undefined) : []),
        `    ${on ? paint(c, "cyan", "›") : " "} ${on ? paint(c, "bold", label) : label}`,
        ...(look.hints && withHints ? [`      ${numbered ? "   " : ""}${paint(c, "dim", hintLine)}`] : []),
      ];
    };
    const drawnAs = (look: Look) => (from: number, to: number): string[] => shown.slice(from, to).flatMap((i, k) => rowLines(look)(i, k ? shown[from + k - 1] : undefined));
    const pos = Math.max(0, shown.indexOf(this.#at));
    const look = LOOKS.find((l) => drawnAs(l)(pos, pos + 1).length <= room) ?? LOOKS.at(-1)!;
    const drawn = drawnAs(look);
    let top = pos, end = Math.min(pos + 1, shown.length);
    for (let grew = true; grew; ) {
      grew = false;
      if (end < shown.length && drawn(top, end + 1).length <= room) { end++; grew = true; }
      if (top > 0 && drawn(top - 1, end).length <= room) { top--; grew = true; }
    }
    const body = shown.length ? drawn(top, end) : [paint(c, "dim", "  Nothing matches.")];
    const counted = this.items.some((it) => it.section !== undefined) ? shown.filter((i) => this.items[i]!.section !== undefined) : shown;
    const place = counted.indexOf(this.#at);
    const more = end - top < shown.length ? [paint(c, "dim", `  ${top > 0 ? "↑" : " "} ${end < shown.length ? "↓" : " "}${place >= 0 ? `  ${place + 1} of ${counted.length}` : ""}`)] : [];
    const lines = full ? [...header, ...body, ...more, footer] : tiny(maxRows, body, [[title], more, [footer]]);
    return lines.map((l) => clip(l, cols));
  }
}

function tiny(maxRows: number, body: readonly string[], byWorth: readonly (readonly string[])[]): string[] {
  let left = Math.max(0, maxRows - body.length);
  const [title, more, footer] = byWorth.map((part) => { const kept = part.slice(0, left); left -= kept.length; return kept; });
  return [...title!, ...body, ...more!, ...footer!];
}

export type SecretOutcome = { done: string } | { back: true } | { cancel: true } | undefined;

export class Secret {
  #text: string;
  constructor(readonly title: string, readonly color = true, readonly reveal = false, initial = "", readonly frame: Frame = {}) { this.#text = initial; }

  apply(key: Key): SecretOutcome {
    if (key.kind === "text" || key.kind === "paste") { this.#text += key.text.replace(/[\r\n]/g, ""); return undefined; }
    if (key.kind === "ctrl") return key.letter === "c" || key.letter === "d" ? { cancel: true } : undefined;
    if (key.kind !== "key") return undefined;
    if (key.name === "enter") return { done: this.#text.trim() };
    if (key.name === "escape") return { cancel: true };
    if ((key.name === "left" || key.name === "backspace") && !this.#text) return { back: true };
    if (key.name === "backspace") this.#text = this.#text.slice(0, -1);
    return undefined;
  }

  lines(cols: number): string[] {
    const c = this.color;
    const shown = this.reveal
      ? `${this.#text}${paint(c, "faint", "▏")}`
      : this.#text ? paint(c, "dim", `${"•".repeat(Math.min(this.#text.length, 24))}${this.#text.length > 24 ? "…" : ""}  ${this.#text.length} characters`) : paint(c, "faint", "nothing yet");
    const notice = noticeRows(this.frame.notice, cols, c);
    const hints: [string, string][] = [["Enter", "confirm"], ["←", "back when empty"], ["Esc", "cancel"]];
    return [
      ...(this.frame.heading?.length ? [...this.frame.heading.map((l) => `  ${l}`), ""] : []),
      ...(notice.length ? [...notice, ""] : []),
      `  ${paint(c, "bold", this.title)}`, ...bodyRows(this.frame.body, cols, c), "", `    ${shown}`, "", `  ${keyHints(hints, c)}`,
    ].map((l) => clip(l, cols));
  }
}

export interface Suggestion {
  label: string;
  hint?: string;
  insert: string;
  run: boolean;
}

export interface Suggestions { from: number; items: Suggestion[] }

export type Suggest = (text: string, cursor: number) => Suggestions | undefined;

function briefOf(hint: string, max: number): string {
  const sentence = /^(.*?\.)\s/.exec(hint)?.[1] ?? hint;
  if (sentence.length <= max) return sentence;
  const cut = wrap(sentence, Math.max(1, max - 1))[0] ?? "";
  return `${cut}…`;
}

export function suggestionLines(list: Suggestion[], selected: number, cols: number, maxRows: number, color: boolean): string[] {
  const hasMore = list.length > Math.max(1, maxRows - 1);
  const room = Math.max(1, maxRows - 1 - (hasMore ? 1 : 0));
  const count = Math.min(list.length, room);
  const top = Math.min(Math.max(0, selected - Math.floor(count / 2)), Math.max(0, list.length - count));
  const width = Math.min(Math.max(...list.map((s) => s.label.length)) + 3, Math.floor(cols / 2));
  const rows = list.slice(top, top + count).map((s, k) => {
    const on = top + k === selected;
    const label = s.label.padEnd(width);
    const hintCols = Math.max(4, cols - `  › ${label}`.length);
    const hint = s.hint ? briefOf(s.hint, hintCols) : "";
    return clip(`  ${on ? paint(color, "cyan", "›") : " "} ${on ? paint(color, "cyan", paint(color, "bold", label)) : label}${hint ? paint(color, "dim", hint) : ""}`, cols);
  });
  const more = hasMore ? [paint(color, "dim", `  ${top > 0 ? "↑" : " "} ${top + count < list.length ? "↓" : " "}  ${selected + 1} of ${list.length}`)] : [];
  const run = list[selected]?.run ?? false;
  return [...rows, ...more, clip(keyHints([["↑ ↓", "choose"], ["Enter", run ? "run" : "complete"], ["Tab", "complete"], ["Esc", "close"]], color), cols)];
}

export interface Chip {
  name: string;
  refused?: boolean;
}

export function chipLines(chips: Chip[], cols: number, color: boolean): string[] {
  if (!chips.length) return [];
  const row = `  ${chips.map((c) => (c.refused ? `${paint(color, "red", "✗")} ${c.name}` : c.name)).join("   ")}`;
  const refused = chips.filter((c) => c.refused).length;
  const hint = `  ${paint(color, "dim", `${chips.length} attached — Backspace on an empty line removes the last${refused ? ` — ${refused} will not be sent` : ""}`)}`;
  return [clip(row, cols), clip(hint, cols)];
}

export interface Watch {
  everyMs?: number;
  pushed?: (redraw: () => void) => () => void;
  next(): Promise<{ items?: Choice[]; frame?: Frame; at?: number; auto?: number } | undefined>;
}

export interface WorkContext {
  log(line: string): void;
  signal: AbortSignal;
}

export function workLines(title: string, frame: Frame, log: string[], cols: number, color: boolean): string[] {
  const notice = noticeRows(frame.notice, cols, color);
  const lines = [
    ...(frame.heading?.length ? [...frame.heading.map((l) => `  ${l}`), ""] : []),
    ...(notice.length ? [...notice, ""] : []),
    `  ${paint(color, "bold", title)}`,
    "",
    ...(frame.body ?? []).flatMap((l) => wrap(l, Math.max(20, cols - 6)).map((r) => `    ${paint(color, "dim", r)}`)),
    ...(frame.body?.length ? [""] : []),
    ...log.slice(-6).map((l) => `    ${paint(color, "faint", l)}`),
    ...(log.length ? [""] : []),
    ...(frame.status ? [`    ${paint(color, "yellow", "●")} ${paint(color, "dim", frame.status)}`, ""] : []),
    `  ${keyHints([...(frame.actions ?? []).map((a) => [a.key.toUpperCase(), a.label] as [string, string]), ["←", "back"], ["Esc", "cancel"]], color)}`,
  ];
  return lines.map((l) => clip(l, cols));
}
