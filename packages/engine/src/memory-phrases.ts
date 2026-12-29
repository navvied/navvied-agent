import { ENGLISH, MEMORY_WORDS, type Phrases } from "./memory-words.ts";
import type { Scope } from "./memory.ts";
import { escaped, fold } from "./text-match.ts";

const LETTER = "\\p{L}\\p{M}\\p{N}";

interface Way { re: RegExp; gaps: boolean }

function waysOf(list: readonly string[], language: Phrases, anywhere: boolean): Way[] {
  const dense = language.dense === true;
  const polite = [...(language.polite ?? [])].sort((a, b) => b.length - a.length).map(escaped);
  const before = anywhere ? (dense ? "" : `(?<![${LETTER}])`) : `^${polite.length ? `(?:(?:${polite.join("|")})[,:]?\\s*)?` : ""}`;
  return [...list].sort((a, b) => b.length - a.length).map((phrase) => {
    const parts = phrase.split("…").map((p) => escaped(p.trim()).replace(/ /g, dense ? "" : ",?\\s+"));
    return { re: new RegExp(`${before}${parts.join("(.{1,80}?)")}${dense ? "" : `(?![${LETTER}])`}`, "iu"), gaps: parts.length > 1 };
  });
}

interface Compiled { language: Phrases; name: Way[]; now: Way[]; rule: Way[]; we: Way[]; prefer: Way[] }
let compiled: Compiled[] | undefined;
const languages = (): Compiled[] => (compiled ??= Object.values(MEMORY_WORDS).map((language) => ({
  language,
  name: waysOf(language.name, language, true),
  now: waysOf(language.now, language, false),
  rule: waysOf(language.rule, language, false),
  we: waysOf(language.we, language, false),
  prefer: waysOf(language.prefer, language, false),
})));

function clauseOf(sentence: string, ways: readonly Way[], min: number): string | undefined {
  for (const way of ways) {
    const m = way.re.exec(sentence);
    if (!m) continue;
    const clause = (way.gaps ? m.slice(1).join(" ") : sentence.slice(m.index + m[0].length).replace(/^[,:\s]+/, "")).replace(/\s+/g, " ").trim();
    if (clause.length >= min) return clause;
  }
  return undefined;
}

function nameOf(sentence: string, c: Compiled): string | undefined {
  const { language } = c;
  const ends = language.nameEnd ?? [];
  const shape = language.dense ? /^(?![你他她它])[\p{L}\p{M}]{1,8}/u : language.caseless ? /^[\p{L}\p{M}]+(?: [\p{L}\p{M}]+)?/u : /^\p{Lu}[\p{L}\p{M}'-]*(?: \p{Lu}[\p{L}\p{M}'-]*){0,2}/u;
  for (const way of c.name) {
    const m = way.re.exec(sentence);
    if (!m) continue;
    let name = shape.exec(sentence.slice(m.index + m[0].length).replace(/^[,:\s]+/, ""))?.[0];
    for (const end of ends) if (name?.endsWith(end)) name = name.slice(0, -end.length).trim();
    if (name && !ends.includes(name) && name.length >= (language.dense ? 1 : 2)) return name;
  }
  return undefined;
}

export function byPhrases(sentence: string): { scope: Scope; text: string } | undefined {
  for (const c of languages()) {
    const dense = c.language.dense === true;
    const name = nameOf(sentence, c);
    if (name) return { scope: "user", text: `The person's name is ${name}` };
    const clause = clauseOf(sentence, c.now, dense ? 2 : 6);
    if (clause) return { scope: "project", text: clause };
    if (clauseOf(sentence, c.rule, dense ? 1 : 6) !== undefined || clauseOf(sentence, c.we, dense ? 1 : 3) !== undefined) return { scope: "project", text: sentence };
    if (clauseOf(sentence, c.prefer, dense ? 1 : 5) !== undefined) return { scope: "user", text: sentence };
  }
  return undefined;
}

const endOf = (words: readonly string[], dense: boolean): RegExp | undefined => {
  if (!words.length) return undefined;
  const any = [...words].sort((a, b) => b.length - a.length).map((w) => escaped(w).replace(/ /g, dense ? "" : "\\s+")).join("|");
  const before = dense ? "" : `(?<![${LETTER}])`, after = dense ? "" : `(?![${LETTER}])`;
  return new RegExp(`(?:[\\s,:;]*${before}(?:${any})${after})+[\\s.!]*$`, "iu");
};
let fillerEnds: RegExp[] | undefined;
const fillerPatterns = (): RegExp[] =>
  (fillerEnds ??= [endOf(ENGLISH.filler, false), ...Object.values(MEMORY_WORDS).map((l) => endOf(l.filler, l.dense === true))].filter((e): e is RegExp => e !== undefined));

export function withoutFiller(note: string): string {
  let out = note.trim();
  for (let again = true; again;) {
    again = false;
    for (const e of fillerPatterns()) { const next = out.replace(e, "").trim(); if (next && next !== out) { out = next; again = true; } }
  }
  return out;
}

const CASELESS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const WORD_GOES_ON = new RegExp(`[${LETTER}]`, "u");
const AGENT_NAMED = [ENGLISH, ...Object.values(MEMORY_WORDS)].flatMap((words) => words.agent).map((phrase) => fold(phrase));
export const namesTheAgent = (text: string): boolean => {
  const said = fold(text).trim();
  return AGENT_NAMED.some((phrase) => said.startsWith(phrase) && (CASELESS.test(phrase) || !WORD_GOES_ON.test(said.charAt(phrase.length))));
};
