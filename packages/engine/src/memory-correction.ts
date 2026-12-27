import { hideSecrets } from "./redact.ts";

const TOKEN = /([\p{L}\p{N}_@/-]+(?:\.[\p{L}\p{N}_@/-]+)*)/u;
const NEAR = "[\\p{L}\\p{N}_@/-]";
const escaped = (t: string): string => t.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

type Kind = "number" | "path" | "word";
const kindOf = (token: string): Kind => (/^\d+(?:\.\d+)*$/.test(token) ? "number" : token.includes("/") ? "path" : "word");

interface Changed { was: string; now: string; line: string }

function oneTokenChanged(wasLine: string, line: string): Changed | undefined {
  const was = wasLine.split(TOKEN), now = line.split(TOKEN);
  if (was.length !== now.length) return undefined;
  const differ = was.flatMap((piece, i) => (piece === now[i] ? [] : [i]));
  return differ.length === 1 && differ[0]! % 2 === 1 ? { was: was[differ[0]!]!, now: now[differ[0]!]!, line } : undefined;
}

const safe = (text: string): boolean => hideSecrets(text) === text;

export function correctedFact(fact: string, wasLine: string, lines: readonly string[]): string | undefined {
  if (lines.includes(wasLine)) return undefined;
  const found = lines.flatMap((line) => { const changed = oneTokenChanged(wasLine, line); return changed ? [changed] : []; });
  const changed = found.length === 1 ? found[0]! : undefined;
  if (!changed || kindOf(changed.was) !== kindOf(changed.now) || !safe(changed.line) || !safe(changed.now)) return undefined;
  const at = new RegExp(`(?<!${NEAR})${escaped(changed.was)}(?!${NEAR}|\\.${NEAR})`, "gu");
  const held = [...fact.matchAll(at)];
  return held.length === 1 ? fact.slice(0, held[0]!.index) + changed.now + fact.slice(held[0]!.index! + changed.was.length) : undefined;
}
