import { hideInItems, hideSecrets } from "@navvied/engine";
import type { ExportFormat, HistoryItem } from "@navvied/protocol";

export const EXPORT_KIND = "navvied-conversation";
const EXPORT_VERSION = 1;
const NAME_MOST = 48;
const FALLBACK_NAME = "conversation";
const EXTENSIONS: Readonly<Record<ExportFormat, string>> = { markdown: "md", json: "json" };
const SPEAKERS: Readonly<Record<"user" | "assistant", string>> = { user: "You", assistant: "Agent" };

export interface ExportSource { id: string; title: string; items: readonly HistoryItem[]; project?: string; imported?: string }
export interface Exported { name: string; text: string }

const fenced = (text: string, language = ""): string => {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${text.replace(/\n$/, "")}\n${fence}`;
};

const stepOf = (item: HistoryItem): string => {
  const step = item.step ?? {};
  const parts = [`### ${item.text}${step.status === "error" ? " (failed)" : ""}`];
  if (step.input !== undefined) parts.push(`Input\n\n${fenced(typeof step.input === "string" ? step.input : JSON.stringify(step.input, null, 2), typeof step.input === "string" ? "" : "json")}`);
  if (step.output) parts.push(`Output${step.truncated ? " (cut short)" : ""}\n\n${fenced(step.output)}`);
  return parts.join("\n\n");
};

const markdownOf = (c: ExportSource, at: string): string => {
  const head = [`# ${c.title}`, [`Exported from navvied on ${at}.`, ...(c.imported ? [`Brought in from ${c.imported}.`] : [])].join(" ")];
  const body = c.items.flatMap((i) => (i.k === "tool" ? [stepOf(i)] : i.k === "summary" ? [] : [`## ${SPEAKERS[i.k]}\n\n${i.text}`]));
  return `${[...head, ...body].join("\n\n")}\n`;
};

const nameOf = (title: string, at: string, format: ExportFormat): string => {
  const words = title.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join("-").slice(0, NAME_MOST).replace(/-+$/, "") || FALLBACK_NAME;
  return `navvied-${words}-${at}.${EXTENSIONS[format]}`;
};

export function exportConversation(source: ExportSource, format: ExportFormat, now: Date = new Date()): Exported {
  const at = now.toISOString().slice(0, 10);
  const safe: ExportSource = { ...source, title: hideSecrets(source.title), items: hideInItems(source.items) };
  const text = format === "markdown"
    ? markdownOf(safe, at)
    : `${JSON.stringify({ kind: EXPORT_KIND, version: EXPORT_VERSION, id: safe.id, title: safe.title, exported: now.toISOString(), ...(safe.project ? { project: safe.project } : {}), ...(safe.imported ? { imported: safe.imported } : {}), items: safe.items }, null, 2)}\n`;
  return { name: nameOf(safe.title, at, format), text };
}
