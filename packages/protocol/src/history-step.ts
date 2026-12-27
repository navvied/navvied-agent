import type { EngineEvent, HistoryItem, HistoryStep, ToolStatus } from "./types.ts";

export const CARRIED_TEXT = 4000;
export const CARRIED_OUTPUT = 30_000;
const CARRIED_DEPTH = 8;
const CARRIED_ENTRIES = 100;

type Ran = Omit<HistoryStep, "status" | "parent"> & { status?: ToolStatus };

export const historyStepOf = (e: Ran): HistoryStep => ({
  ...(e.status === "done" || e.status === "error" ? { status: e.status } : {}),
  ...(e.input !== undefined ? { input: e.input } : {}),
  ...(typeof e.output === "string" ? { output: e.output } : {}),
  ...(typeof e.code === "number" || e.code === null ? { code: e.code } : {}),
  ...(typeof e.ms === "number" ? { ms: e.ms } : {}),
  ...(typeof e.startedAt === "number" ? { startedAt: e.startedAt } : {}),
  ...(typeof e.outcome === "string" ? { outcome: e.outcome } : {}),
  ...(e.truncated === true ? { truncated: true as const } : {}),
});

export const savedStepOf = (raw: unknown): HistoryStep | undefined => {
  if (typeof raw !== "object" || raw === null) return undefined;
  const s = raw as HistoryStep;
  return { ...historyStepOf(s), ...(Number.isInteger(s.parent) && (s.parent as number) > 0 ? { parent: s.parent } : {}) };
};

const clipped = (value: unknown, most: number, depth = 0): unknown => {
  if (typeof value === "string") return value.length > most ? value.slice(0, most) : value;
  if (typeof value !== "object" || value === null) return value;
  if (depth >= CARRIED_DEPTH) return undefined;
  if (Array.isArray(value)) return value.slice(0, CARRIED_ENTRIES).map((v) => clipped(v, most, depth + 1));
  return Object.fromEntries(Object.entries(value).slice(0, CARRIED_ENTRIES).map(([k, v]) => [k, clipped(v, most, depth + 1)]));
};

export const carriedStepOf = (raw: unknown, most: number = CARRIED_OUTPUT): HistoryStep | undefined => {
  const step = savedStepOf(raw);
  if (!step) return undefined;
  const input = step.input === undefined ? {} : { input: clipped(step.input, most) };
  const cut = step.output !== undefined && step.output.length > most;
  return { ...step, ...input, ...(cut ? { output: step.output!.slice(0, most), truncated: true as const } : {}) };
};

export const helperAt = (items: readonly HistoryItem[], at: number): number | undefined => {
  const back: unknown = items[at]?.step?.parent;
  return Number.isInteger(back) && (back as number) > 0 && at - (back as number) >= 0 ? at - (back as number) : undefined;
};

export function withoutSummaries(items: readonly HistoryItem[]): HistoryItem[] {
  const kept: HistoryItem[] = [];
  const movedTo = new Map<number, number>();
  items.forEach((item, at) => {
    if (item.k === "summary") return;
    movedTo.set(at, kept.length);
    const helper = helperAt(items, at);
    const to = helper === undefined ? undefined : movedTo.get(helper);
    if (!item.step || item.step.parent === undefined) { kept.push(item); return; }
    const { parent: _was, ...step } = item.step;
    kept.push({ ...item, step: to === undefined ? step : { ...step, parent: kept.length - to } });
  });
  return kept;
}

const sizeOf = (items: readonly HistoryItem[]): number => JSON.stringify(items).length;

export function withinChars(items: readonly HistoryItem[], most: number): HistoryItem[] {
  const out = items.slice();
  let size = sizeOf(out);
  for (let at = 0; at < out.length && size > most; at++) {
    const item = out[at]!;
    if (!item.step?.output) continue;
    size -= JSON.stringify(item.step.output).length - 2;
    out[at] = { ...item, step: { ...item.step, output: "", truncated: true } };
  }
  return out;
}

export const TRANSFER_PARTS = 60;
export const TRANSFER_PART_ITEMS = 150;
const TRANSFER_PART_CHARS = 200_000;
const SHORT_INPUT = 200;

const sentOf = (item: HistoryItem): HistoryItem => {
  const step = item.step ? carriedStepOf(item.step) : undefined;
  return { k: item.k, text: item.text.slice(0, CARRIED_TEXT), ...(step ? { step } : {}) };
};

const withoutOutput = (step: HistoryStep): HistoryStep => (step.output ? { ...step, output: "", truncated: true } : step);
const withShortInput = (step: HistoryStep): HistoryStep => (step.input === undefined ? step : { ...step, input: clipped(step.input, SHORT_INPUT), truncated: true });

function packed(items: readonly HistoryItem[], sizes: readonly number[]): HistoryItem[][] {
  const parts: HistoryItem[][] = [[]];
  let size = 0;
  items.forEach((item, at) => {
    const last = parts.at(-1)!;
    if (last.length && (last.length >= TRANSFER_PART_ITEMS || size + sizes[at]! > TRANSFER_PART_CHARS)) { parts.push([]); size = 0; }
    parts.at(-1)!.push(item);
    size += sizes[at]!;
  });
  return parts;
}

function shrinkOldest(sent: HistoryItem[], sizes: number[], from: number, over: number, shrink: (step: HistoryStep) => HistoryStep): number {
  let at = from;
  for (let left = over; at < sent.length && left > 0; at++) {
    const step = sent[at]!.step;
    if (!step) continue;
    sent[at] = { ...sent[at]!, step: shrink(step) };
    const size = JSON.stringify(sent[at]).length;
    left -= sizes[at]! - size;
    sizes[at] = size;
  }
  return at;
}

export function partsToSend(items: readonly HistoryItem[]): HistoryItem[][] {
  const sent = withoutSummaries(items).map(sentOf);
  if (sent.length > TRANSFER_PARTS * TRANSFER_PART_ITEMS) return [];
  const sizes = sent.map((item) => JSON.stringify(item).length);
  let parts = packed(sent, sizes);
  for (const shrink of [withoutOutput, withShortInput]) {
    let at = 0;
    while (at < sent.length && parts.length > TRANSFER_PARTS) {
      at = shrinkOldest(sent, sizes, at, (parts.length - TRANSFER_PARTS) * TRANSFER_PART_CHARS, shrink);
      parts = packed(sent, sizes);
    }
  }
  return parts.length <= TRANSFER_PARTS ? parts : [];
}

const savedId = (at: number): string => `saved-${at}`;

export function replayOf(items: readonly HistoryItem[]): EngineEvent[] {
  const out: EngineEvent[] = [];
  const open: { at: number; item: HistoryItem }[] = [];
  const helpers = new Set(items.map((_, at) => helperAt(items, at)).filter((at): at is number => at !== undefined));
  let turn = false;
  const end = (at: number, item: HistoryItem): void => {
    const { parent: _back, ...step } = savedStepOf(item.step) ?? {};
    const helper = helperAt(items, at);
    out.push({ ev: "tool", id: savedId(at), name: item.text, ...step, status: step.status ?? "done", ...(helper !== undefined ? { parent: savedId(helper) } : {}) });
  };
  const closeUntil = (keep: number | undefined): void => {
    while (open.length && open.at(-1)!.at !== keep) { const o = open.pop()!; end(o.at, o.item); }
  };
  const finishTurn = (): void => { closeUntil(undefined); if (turn) out.push({ ev: "done", stop: "end_turn" }); turn = false; };
  items.forEach((item, at) => {
    if (item.k === "user") { finishTurn(); turn = true; out.push({ ev: "user", qid: item.qid ?? savedId(at), text: item.text, ...(item.from ? { from: item.from } : {}) }); return; }
    if (item.k === "summary") return;
    turn = true;
    const helper = item.k === "tool" ? helperAt(items, at) : undefined;
    closeUntil(helper);
    if (item.k === "assistant") { out.push({ ev: "text", text: item.text }); return; }
    const input = savedStepOf(item.step)?.input;
    out.push({ ev: "tool", id: savedId(at), name: item.text, status: "running", ...(input !== undefined ? { input } : {}), ...(helper !== undefined ? { parent: savedId(helper) } : {}) });
    if (helpers.has(at)) open.push({ at, item }); else end(at, item);
  });
  finishTurn();
  return out;
}
