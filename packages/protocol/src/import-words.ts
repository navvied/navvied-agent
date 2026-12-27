import type { EngineEvent, ExportFormat } from "./types.ts";

type Imported = Extract<EngineEvent, { ev: "imported" }>;

const conversations = (n: number): string => `${n} conversation${n === 1 ? "" : "s"}`;

export const EXPORT_WORDS: Readonly<Record<ExportFormat, string>> = { markdown: "Markdown", json: "JSON" };

export function importedSaid(e: Imported): string {
  if (!e.from) return e.count ? `Brought ${conversations(e.count)} to this computer.` : "Nothing was waiting in the cloud.";
  return `Brought in ${e.count} from ${e.from}.${e.notKept ? ` ${e.notKept} not kept.` : ""}`;
}
