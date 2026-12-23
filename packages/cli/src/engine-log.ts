import type { EngineLogEntry } from "@navvied/engine";

const SAFE_VALUE = /^[\w.:@/-]+$/;

const valueOf = (value: unknown): string => {
  const text = String(value);
  return SAFE_VALUE.test(text) ? text : JSON.stringify(text);
};

export function engineLogLine(entry: EngineLogEntry, at: Date): string {
  const { at: what, ...fields } = entry;
  return `${at.toISOString()} ${what} ${Object.entries(fields).map(([name, value]) => `${name}=${valueOf(value)}`).join(" ")}\n`;
}

export const engineLog = (out: { write(text: string): void }, now: () => Date = () => new Date()) => (entry: EngineLogEntry): void => { out.write(engineLogLine(entry, now())); };
