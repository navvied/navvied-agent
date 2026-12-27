import type { Message, Provider, RetryInfo } from "./types.ts";

const CHARS_PER_TOKEN = 3.6;
const MOST_SUMMARISED_CHARS = 120_000;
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

export async function compactMessages(messages: Message[], provider: Provider, signal: AbortSignal, keep: number = KEEP_TAIL, on?: { retry?: (info: RetryInfo) => void; hide?: (text: string) => string }): Promise<Message[] | null> {
  if (messages.length < keep + 2) return null;
  let cut = messages.length - keep;
  while (cut < messages.length && messages[cut]?.role === "tool") cut++;
  if (cut >= messages.length) return null;
  const transcript = messages.slice(0, cut).filter((m) => !m.context).map((m) => `${m.role.toUpperCase()}: ${asText(m)}`).join("\n\n").slice(-MOST_SUMMARISED_CHARS);
  const said = (await provider.complete(SUMMARY_SYSTEM, transcript, signal, on?.retry ? { retry: on.retry } : undefined)).trim();
  const summary = on?.hide ? on.hide(said) : said;
  return [
    { role: "user", content: `[Summary of the earlier conversation]\n${summary}`, summary: true },
    { role: "assistant", content: "Understood — continuing from that summary.", summary: true },
    ...messages.slice(cut),
  ];
}
