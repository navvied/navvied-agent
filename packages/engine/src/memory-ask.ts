import { ENGLISH, MEMORY_WORDS, type RememberAsk, type Words } from "./memory-words.ts";
import { alike, fold, slips } from "./text-match.ts";

const CLAUSE_MIN = 6;
const DENSE_CLAUSE_MIN = 2;
const TYPO_MIN = 6;
const DENSE_CHAR = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}`;
const DENSE = new RegExp(`[${DENSE_CHAR}]`, "u");
const PAUSE_CHARS = ":,，：、،";
const TOKEN = new RegExp(`[${DENSE_CHAR}]|[${PAUSE_CHARS}]|(?:(?![${DENSE_CHAR}])[\\p{L}\\p{M}\\p{N}])+`, "gu");
const PAUSES: ReadonlySet<string> = new Set(PAUSE_CHARS);
const EDGES = new RegExp(`^[\\s${PAUSE_CHARS}]+|[\\s${PAUSE_CHARS}]+$`, "gu");
const EQUALS = /=/;
const VALUE = /\p{N}|[_./\\<>=@#]|\p{L}-\p{L}/u;

interface Token { word: string; at: number; end: number }
type Phrase = readonly string[];
interface List { first: ReadonlyMap<string, readonly Phrase[]>; typo: readonly Phrase[]; all: readonly Phrase[]; typos: boolean }

export type Ask = { kind: "clause"; clause: string; how: How } | { kind: "before" } | { kind: "next" };
export type How = "bare" | "spoken" | "marked" | "connected";
export type ClauseKind = "refused" | "rule" | "fact" | "value" | "plain";

const tokensOf = (text: string): Token[] => [...text.matchAll(TOKEN)].map((m) => ({ word: fold(m[0]), at: m.index, end: m.index + m[0].length }));
const wordsOfPhrase = (phrase: string): Phrase => tokensOf(phrase).map((t) => t.word);

const LANGUAGES: readonly Words[] = [ENGLISH, ...Object.values(MEMORY_WORDS)];

function listOf(pick: (words: Words) => readonly string[] | undefined, typos = false): List {
  const all = [...new Set(LANGUAGES.flatMap((w) => pick(w) ?? []))].map(wordsOfPhrase).filter((p) => p.length).sort((a, b) => b.length - a.length);
  const first = new Map<string, Phrase[]>();
  for (const p of all) first.set(p[0]!, [...(first.get(p[0]!) ?? []), p]);
  return { first, typo: typos ? all.filter((p) => p[0]!.length >= TYPO_MIN) : [], all, typos };
}
const askList = (pick: (ask: RememberAsk) => readonly string[] | undefined, typos = false): List => listOf((w) => pick(w.ask), typos);

const LISTS = {
  polite: listOf((w) => w.polite),
  lead: listOf((w) => w.lead),
  filler: listOf((w) => w.filler),
  remember: askList((a) => a.remember, true),
  store: askList((a) => a.store, true),
  pointer: askList((a) => a.pointer),
  connector: askList((a) => a.connector),
  before: askList((a) => a.before),
  scope: askList((a) => a.scope, true),
  copula: askList((a) => a.copula),
  negated: askList((a) => a.negated),
  taskStart: askList((a) => a.taskStart),
  question: askList((a) => a.question),
  recall: askList((a) => a.recall),
  role: askList((a) => a.role),
  negation: askList((a) => a.negation),
  correction: askList((a) => a.correction),
  reported: askList((a) => a.reported),
};
const NEAR: ReadonlySet<string> = new Set(LANGUAGES.flatMap((w) => w.ask.near ?? []).map(fold));

const sameWord = (said: string, known: string, typos: boolean): boolean =>
  said === known || (typos && known.length >= TYPO_MIN && alike(said, known) && Math.abs(said.length - known.length) <= slips(known));
const isPause = (token: Token | undefined): boolean => token !== undefined && PAUSES.has(token.word);
const fits = (token: Token | undefined, word: string, typos: boolean): boolean => token !== undefined && !PAUSES.has(token.word) && sameWord(token.word, word, typos);
const phraseAt = (tokens: readonly Token[], from: number, p: Phrase, typos = false): boolean => p.every((word, k) => fits(tokens[from + k], word, typos));

function lengthAt(tokens: readonly Token[], from: number, list: List): number {
  const token = tokens[from];
  if (!token || PAUSES.has(token.word)) return 0;
  let best = 0;
  for (const p of list.first.get(token.word) ?? []) if (p.length > best && phraseAt(tokens, from, p, list.typos)) best = p.length;
  if (token.word.length >= TYPO_MIN - 1) for (const p of list.typo) if (p.length > best && phraseAt(tokens, from, p, true)) best = p.length;
  return best;
}

const lengthEndingAt = (tokens: readonly Token[], end: number, list: List): number =>
  list.all.find((p) => p.length <= end && phraseAt(tokens, end - p.length, p, list.typos))?.length ?? 0;

const anywhere = (tokens: readonly Token[], list: List): boolean => tokens.some((_, i) => lengthAt(tokens, i, list) > 0);

function skipBack(tokens: readonly Token[], end: number, list: List): number {
  let at = end;
  for (let n = lengthEndingAt(tokens, at, list); n; n = lengthEndingAt(tokens, at, list)) at -= n;
  return at;
}

interface Verb { length: number; store: boolean }

function verbAt(tokens: readonly Token[], at: number, short: boolean): Verb | undefined {
  if (NEAR.has(tokens[at]?.word ?? "")) return undefined;
  const remember = lengthAt(tokens, at, LISTS.remember), store = short ? lengthAt(tokens, at, LISTS.store) : 0;
  return remember || store ? { length: Math.max(remember, store), store: store > remember } : undefined;
}

interface Head { end: number; how: How; strong: boolean }

function pastVerb(tokens: readonly Token[], from: number): Head {
  let at = from, spoken = false, strong = false;
  for (;;) {
    if (isPause(tokens[at])) { at++; strong = true; continue; }
    const pointer = lengthAt(tokens, at, LISTS.pointer);
    if (pointer && (at + pointer === tokens.length || isPause(tokens[at + pointer]))) { at += pointer; spoken = true; continue; }
    const scope = lengthAt(tokens, at, LISTS.scope);
    if (scope) { at += scope; strong = true; continue; }
    const filler = lengthAt(tokens, at, LISTS.filler);
    if (filler) { at += filler; spoken = true; continue; }
    const connector = lengthAt(tokens, at, LISTS.connector);
    if (connector) return { end: at + connector, how: "connected", strong: true };
    return { end: at, how: strong ? "marked" : spoken ? "spoken" : "bare", strong };
  }
}

function clauseAsk(text: string, how: How): Ask | undefined {
  const clause = text.replace(EDGES, "").trim();
  return clause.length >= (DENSE.test(clause) ? DENSE_CLAUSE_MIN : CLAUSE_MIN) ? { kind: "clause", clause, how } : undefined;
}

function askFirst(sentence: string, tokens: readonly Token[], short: boolean): Ask | undefined {
  const verb = verbAt(tokens, 0, short);
  if (!verb) return undefined;
  const head = pastVerb(tokens, verb.length);
  if (head.end >= tokens.length) return { kind: isPause(tokens.at(-1)) ? "next" : "before" };
  if (verb.store && !head.strong) return undefined;
  const how = head.how === "bare" && DENSE.test(tokens[0]!.word) ? "connected" : head.how;
  return clauseAsk(sentence.slice(tokens[head.end]!.at), how);
}

function askLast(sentence: string, tokens: readonly Token[], short: boolean): Ask | undefined {
  for (let k = 1; k < tokens.length; k++) {
    const verb = verbAt(tokens, k, short);
    if (!verb || pastVerb(tokens, k + verb.length).end < tokens.length || isPause(tokens.at(-1))) continue;
    const polite = skipBack(tokens, k, LISTS.polite);
    const joined = lengthEndingAt(tokens, polite, LISTS.before);
    const cut = polite - joined;
    if (cut > 0 && (joined || isPause(tokens[cut - 1]))) return clauseAsk(sentence.slice(0, tokens[cut]!.at), joined ? "connected" : "spoken");
  }
  return undefined;
}

export function askOf(sentence: string, short: boolean): Ask | undefined {
  const tokens = tokensOf(sentence);
  return askFirst(sentence, tokens, short) ?? askLast(sentence, tokens, short);
}

const valuesIn = (text: string): string[] => text.split(/\s+/).filter((w) => VALUE.test(w));

export function clauseKind(clause: string): ClauseKind {
  const tokens = tokensOf(clause);
  if (lengthAt(tokens, 0, LISTS.negated)) return "rule";
  if (lengthAt(tokens, 0, LISTS.taskStart) || lengthAt(tokens, 0, LISTS.question)) return "refused";
  const fact = EQUALS.test(clause) || anywhere(tokens, LISTS.copula), value = valuesIn(clause).length > 0;
  if (!fact && !value && anywhere(tokens, LISTS.recall)) return "refused";
  return fact ? "fact" : value ? "value" : "plain";
}

const playsRole = (tokens: readonly Token[]): boolean =>
  tokens.some((_, i) => { const n = lengthAt(tokens, i, LISTS.role); return n > 0 && !lengthAt(tokens, i + n, LISTS.negation); });

export function speaksForOthers(sentence: string): boolean {
  const tokens = tokensOf(sentence);
  return playsRole(tokens) || anywhere(tokens, LISTS.reported);
}

export function corrected(fact: string, next: string | undefined): string | undefined {
  const tokens = next === undefined ? [] : tokensOf(next);
  const opening = lengthAt(tokens, 0, LISTS.correction);
  const rest = opening && tokens[opening] ? next!.slice(tokens[opening]!.at).replace(EDGES, "").trim() : "";
  if (!rest || /\s/.test(rest) || !VALUE.test(rest)) return fact;
  const old = valuesIn(fact);
  return old.length === 1 ? fact.replace(old[0]!, rest) : undefined;
}

const SEPARATED = new RegExp(`^(?:$|[\\s${PAUSE_CHARS}]|[${DENSE_CHAR}])`, "u");

export function withoutLead(sentence: string, deep = false): string {
  const tokens = tokensOf(sentence);
  let at = 0;
  for (;;) {
    if (isPause(tokens[at])) { at++; continue; }
    const polite = lengthAt(tokens, at, LISTS.polite), lead = polite ? 0 : lengthAt(tokens, at, LISTS.lead);
    const n = polite || lead;
    if (!n) break;
    const after = sentence.slice(tokens[at + n - 1]!.end);
    if (!SEPARATED.test(after) || (lead && !deep && !isPause(tokens[at + n]))) break;
    at += n;
  }
  return at ? (tokens[at] ? sentence.slice(tokens[at]!.at) : "") : sentence;
}
