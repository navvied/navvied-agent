import { ENGLISH, MEMORY_WORDS, SUPPORT_WORDS } from "./memory-words.ts";
import { alike, escaped, fold } from "./text-match.ts";
import { withoutFiller } from "./memory-phrases.ts";
import { askOf, withoutLead } from "./memory-ask.ts";
import { extractByRules } from "./memory-extract.ts";

const TOKEN = /[\p{L}\p{N}][\p{L}\p{N}._+#/'’-]*|[.,;:!?()|]/gu;
const PUNCTUATION = /^[.,;:!?()|]$/;
const TRAILING = /[._+#/'’-]+$/;
const ARTICLES: readonly string[] = ["a", "an", "the"];
const FILLERS: ReadonlySet<string> = new Set([...ARTICLES, ...SUPPORT_WORDS.particles, ...Object.values(MEMORY_WORDS).flatMap((p) => [...p.filler, ...(p.polite ?? [])]).filter((w) => !w.includes(" ")).map((w) => fold(w))]);

const NOT = SUPPORT_WORDS.negations[0]!;
const CONTRACTED = /^(do|does|did|ca|wo|should|would|could|is|are|was|were|have|has|had|must|need)n'?t$/;
const WHOLE_FORMS: Readonly<Record<string, string>> = { ca: "can", wo: "will" };
const SHORT_FORMS: Readonly<Record<string, string>> = { "'m": "am", "'re": "are", "'ve": "have", "'ll": "will", "'d": "would" };
const IS_SHORT = new Set(["it's", "that's", "there's", "here's", "what's", "he's", "she's", "who's"]);
const SPELLINGS = SUPPORT_WORDS.spellings;
const NEGATIONS: ReadonlySet<string> = new Set(SUPPORT_WORDS.negations);
const SUBJECT_OF: Readonly<Record<string, string>> = { person: "i", user: "i", "person's": "my", "user's": "my" };
const SUBJECT_VERBS = /^(prefers|uses|wants|likes|needs|has|is|works|lives|writes|runs|keeps|asks|expects)$/;
const FIRST_PERSON_VERBS: Readonly<Record<string, string>> = { is: "am", has: "have" };

const FENCED = /```[\s\S]*?(?:```|$(?![\s\S]))/g;
const QUOTED = /^\s*>.*$/gm;
const SENTENCES = /(?<=[.!?;])\s+|\n+/;
const AUXILIARY_ASKS = "(should|shall|can|could|would|will|is|are|am|do|does|did|may|must)\\s+(i|we|you|they|it|he|she|this|that|there|anyone|someone|everyone)";
const ASKS = new RegExp(`\\?\\s*$|^\\W*(${AUXILIARY_ASKS}|${SUPPORT_WORDS.askStarts.join("|")})\\b`, "i");
const NOT_STATED = new RegExp(`\\b(${SUPPORT_WORDS.notStated.join("|")})\\b`, "i");

interface Token { word: string; denied: boolean }

function spelledOut(raw: string): string[] {
  const word = fold(raw.replace(TRAILING, "")).replace(/’/g, "'");
  const contracted = CONTRACTED.exec(word);
  if (contracted) return [WHOLE_FORMS[contracted[1]!] ?? contracted[1]!, NOT];
  if (IS_SHORT.has(word)) return [word.slice(0, -2), "is"];
  const short = Object.keys(SHORT_FORMS).find((end) => word.endsWith(end) && word.length > end.length);
  if (short) return [word.slice(0, -short.length), SHORT_FORMS[short]!];
  return (SPELLINGS[word] ?? word).split(" ");
}

function tokensOf(sentence: string): Token[] {
  const out: Token[] = [];
  let denied = false;
  for (const [raw] of sentence.matchAll(TOKEN)) {
    if (PUNCTUATION.test(raw)) continue;
    for (const word of spelledOut(raw)) {
      if (!word || FILLERS.has(word)) continue;
      out.push({ word, denied });
      if (NEGATIONS.has(word)) denied = true;
    }
  }
  return out;
}

const statementsOf = (message: string): string[] => message.replace(FENCED, " ").replace(QUOTED, " ").split(SENTENCES).map((s) => s.trim()).filter((s) => s && !ASKS.test(s) && !NOT_STATED.test(s));

const firstPerson = (verb: string): string => FIRST_PERSON_VERBS[verb] ?? (/ies$/.test(verb) ? verb.replace(/ies$/, "y") : /(ch|sh|ss|x|z)es$/.test(verb) ? verb.replace(/es$/, "") : verb.replace(/s$/, ""));

function noteTokens(text: string): Token[] {
  const tokens = tokensOf(text), subject = SUBJECT_OF[tokens[0]?.word ?? ""];
  if (!subject || (subject === "i" && !SUBJECT_VERBS.test(tokens[1]?.word ?? ""))) return tokens;
  return tokens.map((t, i) => (i === 0 ? { ...t, word: subject } : i === 1 && subject === "i" ? { ...t, word: firstPerson(t.word) } : t));
}

const exactOnly = (word: string): boolean => /\p{N}/u.test(word) || NEGATIONS.has(word);
const sameWord = (a: string, b: string): boolean => a === b || (!exactOnly(a) && !exactOnly(b) && alike(a, b));
const same = (a: Token, b: Token): boolean => a.denied === b.denied && sameWord(a.word, b.word);

const spanIn = (note: readonly Token[], sentence: readonly Token[]): boolean => {
  for (let at = 0; at + note.length <= sentence.length; at++) if (note.every((t, i) => same(t, sentence[at + i]!))) return true;
  return false;
};
const wholeOf = (note: readonly Token[], sentence: readonly Token[]): boolean => note.length === sentence.length && spanIn(note, sentence);

const SCOPE_PHRASES = [...ENGLISH.ask.scope ?? [], ...Object.values(MEMORY_WORDS).flatMap((w) => w.ask.scope ?? [])].sort((a, b) => b.length - a.length).map(escaped);
const SCOPE_SAID = new RegExp(`(?<![\\p{L}\\p{N}])(?:${SCOPE_PHRASES.join("|")})(?![\\p{L}\\p{N}])[\\s,:;]*`, "giu");
const clauseOf = (statement: string): string => {
  const ask = askOf(statement, false), said = withoutFiller(withoutLead(ask?.kind === "clause" ? ask.clause : statement));
  return said.replace(SCOPE_SAID, "").replace(/^[\s,:;]+|[\s,:;.!。！]+$/gu, "");
};
const PASTED = /[{}[\]`]/;
const capitalized = (text: string): string => text.charAt(0).toLocaleUpperCase() + text.slice(1);

export interface PersonsWords { text: string; whole: boolean }

export function personsWordsOf(text: string, messages: readonly string[]): PersonsWords | undefined {
  const note = noteTokens(text);
  if (!note.length) return undefined;
  const facts = extractByRules(messages.map((t, i) => ({ n: i + 1, text: t }))).map((f) => f.text);
  const clauses = [...facts.map((c) => ({ c, tokens: noteTokens(c) })), ...messages.flatMap(statementsOf).filter((st) => !PASTED.test(st)).map(clauseOf).filter(Boolean).map((c) => ({ c, tokens: tokensOf(c) }))];
  if (clauses.some(({ tokens }) => wholeOf(note, tokens))) return { text, whole: true };
  const holding = clauses.find(({ tokens }) => spanIn(note, tokens));
  return holding ? { text: capitalized(holding.c), whole: false } : undefined;
}

export const isPersonsWords = (texts: readonly string[], messages: readonly string[]): boolean => texts.filter((t) => t.trim()).every((t) => personsWordsOf(t, messages)?.whole === true);

export const unheardWords = (text: string, messages: readonly string[]): string[] => {
  const heard = messages.flatMap(statementsOf).flatMap((m) => tokensOf(m).map((t) => t.word));
  const unheard = (w: string): boolean => !FILLERS.has(w) && !heard.some((h) => sameWord(w, h) || sameWord(SUBJECT_OF[w] ?? w, h));
  return [...new Set([...text.matchAll(TOKEN)].map(([raw]) => raw.replace(TRAILING, "")).filter((raw) => raw && !PUNCTUATION.test(raw) && spelledOut(raw).some(unheard)))];
};
