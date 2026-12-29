import { refusedForSize } from "./providers/size-refusal.ts";
import type { Message, Provider, RetryInfo } from "./types.ts";

const CHARS_PER_TOKEN = 3.6;
const MOST_SUMMARISED_CHARS = 120_000;
const LEAST_SUMMARISED_CHARS = 1_000;
export const tokensOfChars = (chars: number): number => Math.ceil(chars / CHARS_PER_TOKEN);
export const estimateTokens = (messages: readonly Message[]): number => tokensOfChars(JSON.stringify(messages).length);

export const COMPACT_AT = 0.85;
export const shouldCompact = (used: number, window: number): boolean => used > window * COMPACT_AT;

export const KEEP_TAIL = 4;
const SUMMARY_SYSTEM =
  "Summarise this conversation between a user and a coding agent so the work can continue from the summary alone. " +
  "Keep: the goal, decisions, files touched and why, commands run and their results, errors and fixes, open tasks, and exact " +
  "names, paths and values. Be dense. No preamble.";

const asText = (m: Message): string =>
  typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((p) => (p.type === "text" ? p.text : "[image]")).join(" ") : JSON.stringify(m.toolCalls ?? "");

async function summaryOf(transcript: string, ask: (part: string) => Promise<string>): Promise<string> {
  for (let part = transcript; ; part = part.slice(Math.ceil(part.length / 2))) {
    try { return (await ask(part)).trim(); }
    catch (e) { if (part.length <= LEAST_SUMMARISED_CHARS || !refusedForSize(e)) throw e; }
  }
}

export const cutFor = (messages: readonly Message[], keep: number = KEEP_TAIL): number | undefined => {
  if (messages.length < keep + 2) return undefined;
  let cut = messages.length - keep;
  while (messages[cut]?.role === "tool") cut++;
  return cut < messages.length ? cut : undefined;
};

export function summarise(messages: readonly Message[], provider: Provider, signal: AbortSignal, retry?: (info: RetryInfo) => void): Promise<string> {
  const transcript = messages.filter((m) => !m.context).map((m) => `${m.role.toUpperCase()}: ${asText(m)}`).join("\n\n");
  return summaryOf(transcript.slice(-MOST_SUMMARISED_CHARS), (part) => provider.complete(SUMMARY_SYSTEM, part, signal, retry ? { retry } : undefined));
}

export const withSummary = (summary: string, rest: readonly Message[]): Message[] => [
  { role: "user", content: `[Summary of the earlier conversation]\n${summary}`, summary: true },
  { role: "assistant", content: "Understood — continuing from that summary.", summary: true },
  ...rest,
];

export async function compactMessages(messages: Message[], provider: Provider, signal: AbortSignal, keep: number = KEEP_TAIL, on?: { retry?: (info: RetryInfo) => void; hide?: (text: string) => string }): Promise<Message[] | null> {
  const cut = cutFor(messages, keep);
  if (cut === undefined) return null;
  const said = await summarise(messages.slice(0, cut), provider, signal, on?.retry);
  return withSummary(on?.hide ? on.hide(said) : said, messages.slice(cut));
}
