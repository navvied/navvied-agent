import { askOf, clauseKind, corrected, speaksForOthers, withoutLead, type How } from "./memory-ask.ts";
import { byPhrases, namesTheAgent, withoutFiller } from "./memory-phrases.ts";
import { QUOTE_MARK, typedLines } from "./memory-typed.ts";
import { holdsSecret, namesSecret } from "./redact.ts";
import { clean, scanText } from "./text-scan.ts";
import type { Scope } from "./memory.ts";

export interface Proposal { scope: Scope; text: string; n?: number }

const MOST_PER_TURN = 3;
const SENTENCE_MIN = 8;
const DENSE_MIN = 4;
const DENSE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const minOf = (s: string): number => (DENSE.test(s) ? DENSE_MIN : SENTENCE_MIN);
const SENTENCE_MAX = 200;
const MODEL_INPUT = 3_000;


const SHORT_REQUEST = 300;


const RULES: readonly { shape: RegExp; scope: Scope; say: (m: RegExpExecArray) => string }[] = [
  { shape: /\b(?:[Mm]y name is|[Cc]all me|[Ii] am called)\s+(\p{Lu}[\p{L}'-]*(?: \p{Lu}[\p{L}'-]*){0,2})/u, scope: "user", say: (m) => `The person's name is ${m[1]}` },
  { shape: /^(?:from now on|going forward|in future),?\s+(.{6,})$/i, scope: "project", say: (m) => m[1]! },
  { shape: /^((?:always|never)\s+.{6,})$/i, scope: "project", say: (m) => m[1]! },
  { shape: /^(don'?t|do not)\s+((?:use|add|edit|touch|commit|run|delete|change)\s+.{3,})$/i, scope: "project", say: (m) => `Do not ${m[2]}` },
  { shape: /^i (prefer|like it when|like it if|like you to)\s+(.{5,})$/i, scope: "user", say: (m) => `The person ${m[1]!.toLowerCase().replace(/^\w+/, (w) => `${w}s`)} ${m[2]}` },
  { shape: /^we (use|chose|decided to|decided on|run|deploy with|deploy to|keep)\s+(.{3,})$/i, scope: "project", say: (m) => `We ${m[1]} ${m[2]}` },
  { shape: /^(?:the|our) (?:project|repo|repository|codebase|app|api|server|database|staging server) (?:is called|is named|uses|runs on|lives in|is on)\s+(.{2,})$/i, scope: "project", say: (m) => m[0] },
];

const secretFree = (text: string, message: string = text): boolean => !namesSecret(text) && !holdsSecret(text, message) && scanText(text).length === 0;

const admissible = (sentence: string): boolean =>
  sentence.length <= SENTENCE_MAX && !/[?？؟]/.test(sentence) && !sentence.includes(QUOTE_MARK) && secretFree(sentence) && !speaksForOthers(sentence);

const eligible = (sentence: string): boolean => sentence.length >= minOf(sentence) && admissible(sentence);

const sentencesOf = (line: string): string[] => line.split(/(?<=[.!;])\s+|(?<=[。！；।؛])\s*/).map((s) => withoutLead(s.trim().replace(/[.!。！।\s]+$/, "").replace(/[’‘]/g, "'"))).filter(Boolean);

interface Unit { text: string; short: boolean; own: boolean }

function unitsOfLine(line: string): Unit[] {
  const said = sentencesOf(line), short = line.length <= SHORT_REQUEST;
  return said.map((text, i) => ({ text, short, own: short || i === 0 || i === said.length - 1 }));
}

const unitsOf = (message: string): (Unit | undefined)[] => typedLines(message).flatMap((line) => (line === undefined ? [undefined] : unitsOfLine(line)));

type Heard = { scope: Scope; text: string };

const byRules = (sentence: string): Heard | undefined =>
  namesTheAgent(sentence) ? { scope: "conversation", text: sentence } : RULES.flatMap((rule) => { const m = rule.shape.exec(sentence); return m ? [{ scope: rule.scope, text: rule.say(m) }] : []; })[0] ?? byPhrases(sentence);

function statedIn(clause: string, how: How, short: boolean): Heard | undefined {
  const kind = clauseKind(clause);
  if (kind === "refused") return undefined;
  if (kind === "rule") return { scope: "project", text: clause };
  const ruled = byRules(clause);
  if (ruled) return ruled;
  const kept = kind === "fact" || (kind === "value" && how !== "bare") || (kind === "plain" && (how === "connected" || (how === "marked" && short)));
  return kept ? { scope: "project", text: clause } : undefined;
}

interface Found { heard: Heard; last: number }

const fromNeighbour = (units: readonly (Unit | undefined)[], at: number): Found | undefined => {
  const sentence = units[at]?.text;
  const heard = sentence !== undefined && eligible(sentence) ? statedIn(sentence, "spoken", false) : undefined;
  return heard && { heard, last: at };
};

function readAs(sentence: string, short: boolean): { sentence: string; ask: ReturnType<typeof askOf> } {
  const ask = askOf(sentence, short);
  if (ask || byRules(sentence)) return { sentence, ask };
  const deeper = withoutLead(sentence, true);
  return deeper === sentence ? { sentence, ask } : { sentence: deeper, ask: askOf(deeper, short) };
}

function heardAt(units: readonly (Unit | undefined)[], i: number): Found | undefined {
  const unit = units[i];
  if (unit === undefined || !admissible(unit.text)) return undefined;
  if (!unit.own) return undefined;
  const { sentence, ask } = readAs(unit.text, unit.short);
  if (!ask) { const heard = unit.short && sentence.length >= minOf(sentence) ? byRules(sentence) : undefined; return heard && { heard, last: i }; }
  if (ask.kind === "before") { const previous = fromNeighbour(units, i - 1); return previous && { heard: previous.heard, last: i }; }
  if (ask.kind === "next") return fromNeighbour(units, i + 1);
  const heard = statedIn(ask.clause, ask.how, unit.short);
  return heard && { heard, last: i };
}

function keepHeard(found: Proposal[], heard: Heard, n: number, message: string): void {
  const text = clean(withoutFiller(heard.text.replace(/\s+/g, " ").trim()));
  if (text.length >= minOf(text) && secretFree(text, message) && !found.some((f) => f.text.toLowerCase() === text.toLowerCase())) found.push({ scope: namesTheAgent(text) ? "conversation" : heard.scope, text: text.charAt(0).toUpperCase() + text.slice(1), n });
}

export function extractByRules(messages: readonly { n: number; text: string }[]): Proposal[] {
  const found: Proposal[] = [];
  for (const { n, text } of messages) {
    if (namesSecret(text)) continue;
    const units = unitsOf(text);
    for (let i = 0; i < units.length && found.length < MOST_PER_TURN; i++) {
      const at = heardAt(units, i);
      const kept = at && corrected(at.heard.text, units[at.last + 1]?.text);
      if (at && kept !== undefined) keepHeard(found, { ...at.heard, text: kept }, n, text);
    }
  }
  return found;
}

const ASK = "Read what the person said. Reply with the lasting facts about the person or their project that they stated (a preference, a convention, a name, a decision), one per line as `project: fact` or `user: fact` (user: true for every project). Skip task details, questions, secrets and anything not stated. Reply `none` when there is nothing.";

export const extractInput = (messages: readonly string[]): string => messages.join("\n---\n").slice(-MODEL_INPUT);

export function parseProposals(reply: string): Proposal[] {
  const found: Proposal[] = [];
  for (const line of reply.split("\n")) {
    const m = /^\s*[-*]?\s*(project|user)\s*:\s*(.{8,})$/i.exec(line);
    if (!m) continue;
    const raw = m[2]!.replace(/\s+/g, " ").trim(), text = clean(raw);
    if (eligible(raw)) found.push({ scope: namesTheAgent(text) ? "conversation" : (m[1]!.toLowerCase() as Scope), text });
  }
  return found.slice(0, MOST_PER_TURN);
}

export async function extractByModel(complete: (system: string, user: string, signal: AbortSignal) => Promise<string>, messages: readonly string[], ms = 20_000): Promise<Proposal[]> {
  const input = extractInput(messages);
  if (!input.trim()) return [];
  try { return parseProposals(await complete(ASK, input, AbortSignal.timeout(ms))); } catch { return []; }
}
