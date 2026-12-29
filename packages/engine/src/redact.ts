import type { ByteFields } from "@navvied/protocol";
import { MEMORY_WORDS } from "./memory-words.ts";
import { LINK_WORDS, PASSWORD_WORDS, PLAIN_ANSWERS, SECRET_TOPIC_WORDS } from "./password-words.ts";

const HIDDEN = "[hidden]";
const HIDDEN_START = "[hidden";
const NAME = /(KEY|TOKEN|SECRET|PASSW(OR)?D|CREDENTIAL|PRIVATE|AUTH)/i;
export const isSecretName = (name: string): boolean => NAME.test(name);
const worth = (value: string): boolean => value.length >= 8 && !value.startsWith("/") && !/\s/.test(value);

const registered = new Set<string>();
const told: ((values: readonly string[]) => void)[] = [];
export function registerSecrets(values: readonly (string | undefined)[]): void {
  const added = values.filter((v): v is string => !!v && worth(v) && !registered.has(v));
  for (const v of added) registered.add(v);
  if (added.length) for (const tell of told) tell(added);
}
export function onSecretsRegistered(tell: (values: readonly string[]) => void): void { told.push(tell); }

export function secretsNow(env: Record<string, string | undefined> = process.env): string[] {
  const found = new Set(registered);
  for (const [name, value] of Object.entries(env)) if (value && NAME.test(name) && worth(value)) found.add(value);
  return [...found].sort((a, b) => b.length - a.length);
}

const BODY_BEFORE = "(?<![A-Za-z0-9_-])";
const KEY_SHAPES: readonly { needles: readonly string[]; shape: string; before?: string }[] = [
  { needles: ["sk-"], shape: String.raw`sk-(?:(?:ant|proj|svcacct|admin|None)-[A-Za-z0-9_-]{20,}|(?:live|test)-[A-Za-z0-9]{16,}|[A-Za-z0-9]{32,})` },
  { needles: ["sk_live_", "sk_test_", "rk_live_", "rk_test_"], shape: String.raw`[sr]k_(?:live|test)_[A-Za-z0-9]{16,}` },
  { needles: ["ak-live-", "ak-test-"], shape: String.raw`ak-(?:live|test)-[A-Za-z0-9]{16,}` },
  { needles: ["ghp_", "gho_", "ghu_", "ghs_", "ghr_"], shape: String.raw`gh[pousr]_[A-Za-z0-9]{20,}` },
  { needles: ["github_pat_"], shape: String.raw`github_pat_[A-Za-z0-9_]{20,}` },
  { needles: ["glpat-", "glptt-"], shape: String.raw`gl(?:pat|ptt)-[A-Za-z0-9_-]{20,}` },
  { needles: ["xoxa-", "xoxb-", "xoxp-", "xoxr-", "xoxs-", "xapp-"], shape: String.raw`(?:xox[abprs]|xapp)-[A-Za-z0-9-]{10,}` },
  { needles: ["hf_"], shape: String.raw`hf_[A-Za-z0-9]{30,}` },
  { needles: ["npm_"], shape: String.raw`npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])` },
  { needles: ["pypi-"], shape: String.raw`pypi-[A-Za-z0-9_-]{50,}` },
  { needles: ["shpat_"], shape: String.raw`shpat_[a-fA-F0-9]{32}(?![A-Za-z0-9])` },
  { needles: ["gsk_"], shape: String.raw`gsk_[A-Za-z0-9]{40,}` },
  { needles: ["xai-"], shape: String.raw`xai-[A-Za-z0-9]{40,}` },
  { needles: ["r8_"], shape: String.raw`r8_[A-Za-z0-9]{37}(?![A-Za-z0-9])` },
  { needles: ["GOCSPX-"], shape: String.raw`GOCSPX-[A-Za-z0-9_-]{28}(?![A-Za-z0-9_-])` },
  { needles: ["dop_v1_"], shape: String.raw`dop_v1_[a-f0-9]{64}(?![A-Za-z0-9])` },
  { needles: ["sbp_"], shape: String.raw`sbp_[a-f0-9]{40}(?![A-Za-z0-9])` },
  { needles: ["lin_api_"], shape: String.raw`lin_api_[A-Za-z0-9]{40}(?![A-Za-z0-9])` },
  { needles: ["AKIA", "ASIA"], shape: String.raw`(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])` },
  { needles: ["AIza"], shape: String.raw`AIza[0-9A-Za-z_-]{30,}` },
  { needles: ["eyJ"], shape: String.raw`eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}` },
  { needles: ["SG."], shape: String.raw`SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}` },
  { needles: ["ya29."], shape: String.raw`ya29\.[A-Za-z0-9_-]{20,}` },
  { needles: ["Bearer"], before: "(?<![A-Za-z0-9])", shape: String.raw`Bearer[ \t]{1,8}[A-Za-z0-9._~+/-]{20,}=*` },
  { needles: [":AA"], before: "(?<![0-9])", shape: String.raw`\d{8,10}:AA[A-Za-z0-9_-]{33}(?![A-Za-z0-9_-])` },
];
const SHAPE_PATTERNS = KEY_SHAPES.map((k) => ({ needles: k.needles, re: new RegExp(`${k.before ?? BODY_BEFORE}${k.shape}`, "g") }));
function shapeMatches(text: string): { at: number; value: string }[] {
  const all: { at: number; value: string }[] = [];
  for (const { needles, re } of SHAPE_PATTERNS) {
    if (!needles.some((n) => text.includes(n))) continue;
    for (const m of text.matchAll(re)) all.push({ at: m.index, value: m[0] });
  }
  if (all.length < 2) return all;
  all.sort((x, y) => x.at - y.at || y.value.length - x.value.length);
  const kept: { at: number; value: string }[] = [];
  for (const m of all) if (!kept.length || m.at >= kept.at(-1)!.at + kept.at(-1)!.value.length) kept.push(m);
  return kept;
}
const WEBHOOKS = /((?:hooks\.slack\.com\/services|(?:discord|discordapp)\.com\/api\/webhooks)\/)([A-Za-z0-9_\/-]{20,})/g;
const USER_MAX = 64;
const ADDRESS_PASSWORD_MAX = 128;
const HOST_LOOK = 256;
const ADDRESS_PASSWORD = new RegExp(String.raw`(:\/\/[^\s/:@]{0,${USER_MAX}}:)([^\s/]{1,${ADDRESS_PASSWORD_MAX}})@(?=[^\s/@]{0,${HOST_LOOK}}(?:[/?#\s]|$))`, "g");

const SECRET_LAST_WORDS: ReadonlySet<string> = new Set(["password", "passwd", "pwd", "pass", "passphrase", "secret", "token", "auth", "authorization", "credential", "credentials", "pin", "sandi", "kunci", "rahasia", "pw", "passcode", "passwort", "kennwort"]);
const OWNED = /^(.{2,})nya$/;
const SECRET_FIRST_WORDS: ReadonlySet<string> = new Set(["sandi", "kunci", "rahasia", "pin"]);
const SECRET_PHRASE_PARTS: ReadonlySet<string> = new Set(["word", "phrase", "code"]);
const SECRET_KEY_KINDS: ReadonlySet<string> = new Set(["api", "private", "access", "secret", "signing", "master", "encryption", "client", "service", "app", "hmac"]);
const GLUED_SECRET = /^(?:\w*(?:password|passwd|pwd|secret|apikey)|(?:\w*)(?:token)|(?:api|private|access|secret|signing|master|encryption|client|service|app|hmac)key|(?:key|store|trust|db|admin|root|user|mysql|pg)pass)$/;
const GLUED_PUBLIC_TOKEN = /^(?:pagination|page|next|continuation|sync|cursor|csrf)token$/;
const PUBLIC_KINDS: ReadonlySet<string> = new Set(["pagination", "page", "next", "continuation", "sync", "cursor", "csrf", "sort", "primary", "cache", "idempotency", "public", "foreign", "partition", "routing"]);
const TRAILING_GENERIC: ReadonlySet<string> = new Set(["value", "val", "str", "string", "raw", "plain", "base", "data"]);

const keyWords = (name: string): string[] => {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  while (words.length > 1 && TRAILING_GENERIC.has(words.at(-1)!)) words.pop();
  return words;
};

export function isSecretKeyName(name: string): boolean {
  const owned = OWNED.exec(name)?.[1];
  if (owned && isSecretKeyName(owned)) return true;
  const words = keyWords(name), last = words.at(-1) ?? "", before = words.at(-2) ?? "";
  if (words.length === 1 && GLUED_SECRET.test(last) && !GLUED_PUBLIC_TOKEN.test(last)) return true;
  if (last === "key") return SECRET_KEY_KINDS.has(before);
  if (last === "apikey") return true;
  if (words.length > 1 && SECRET_FIRST_WORDS.has(words[0]!)) return true;
  if (SECRET_PHRASE_PARTS.has(last) && (before === "secret" || before === "pass")) return true;
  return SECRET_LAST_WORDS.has(last) && !(last === "token" && PUBLIC_KINDS.has(before));
}

export const lastKeyWord = (name: string): string => keyWords(name).at(-1) ?? "";
export const isPublicKeyName = (name: string): boolean => { const words = keyWords(name); return words.length > 1 && PUBLIC_KINDS.has(words.at(-2)!); };

const AUTH_SCHEME = /^(?:token|basic|bearer|digest)[ \t]{1,8}/i;
const AUTH_SCHEME_WORD = /^(?:token|basic|bearer|digest)$/i;
const AUTH_NAME = /^(?:proxy-)?authorization$/i;
const PROSE_NAME = /^(?:Password|Passwd|Passphrase|Token|Auth|Secret|Credentials?)$/;
const PROSE_VERB = /\b(?:must|required|not set|unset|expired|expires|failed|invalid|incorrect|missing|needed|changed|reset|please|enter|type|cannot|can't|will|should|is not|isn't|was|were|has been|have been)\b/i;
const PLAIN_WORD = new RegExp(`^(?:true|false|yes|no|on|off|null|none|nil|undefined|${PLAIN_ANSWERS.join("|")})$`, "i");
const VERSION = /^v?\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?$/;
const PROSE_WORDS = /^\p{L}+(?:\s+\p{L}+)+$/u;
const PASSPHRASE_NAMES: ReadonlySet<string> = new Set(["password", "passwd", "passphrase", "pass", "pwd", "secret", "token", "auth", "credential", "credentials", "sandi", "rahasia", "pin", "passwort", "kennwort", "passe", "contraseña", "senha"]);
const NUMBER = /^-?\d+(?:\.\d+)?$/;
const NUMBER_HIDDEN_DIGITS = 4;
const STATUS_WORD = /^(?:required|optional|disabled|enabled|basic|bearer|digest|oauth2?|jwt|session|cookie|apikey|api_key|token|password|negotiate|ntlm|kerberos|anonymous|expired|missing|invalid|unset|revoked|pending)$/i;
const IDENTIFIER_WORD = /^[a-z]+(?:[A-Z][a-z]+)+$/;
const REFERENCE = /^(?:\$[A-Za-z_][A-Za-z0-9_]*|\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$\{\{[^}]*\}\}|(?:process\.env|os\.environ|env|settings|config)(?:\.[A-Za-z_][A-Za-z0-9_]*|\[["'][A-Za-z_][A-Za-z0-9_]*["']\])+)$/;
const SUBSTITUTION = /^(?:\$\(.*\)|`.*`)$/s;
const PRIMITIVE_TYPE = /^(?:string|number|boolean|bigint|any|unknown|object|never|void|str|int|float|bool|bytes|None|null|undefined)$/;
const GENERIC_TYPE = /^[A-Za-z_][\w.]*(?:\[.*\]|<.*>)$/;
const PLACEHOLDER = /^<[^<>\n]{1,64}>$/;
const IDENTIFIER = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/;
const BLOCK_INDICATOR = /^[|>][+-]?\d?$/;
const ONLY_MARKS = /^(?:\[hidden(?::\d+)?\])+$/;

function closingAt(value: string, open: number): number {
  let depth = 0;
  for (let at = open; at < value.length; at++) {
    const c = value[at];
    if (c === "(" || c === "{" || c === "[") depth++;
    else if ((c === ")" || c === "}" || c === "]") && --depth === 0) return at;
  }
  return -1;
}

function isCall(value: string): boolean {
  let at = 0;
  for (let calls = 0; ; calls++) {
    const name = IDENTIFIER.exec(value.slice(at))?.[0];
    if (!name || value[at + name.length] !== "(") return calls > 0 && at === value.length;
    const close = closingAt(value, at + name.length);
    if (close < 0) return false;
    at = close + 1;
    if (at === value.length) return true;
    if (value[at] !== ".") return false;
    at++;
  }
}

const isTypeExpression = (value: string): boolean => value.replace(/[;,]$/, "").split(/\s*\|\s*/).every((part) => PRIMITIVE_TYPE.test(part) || GENERIC_TYPE.test(part));
const isObjectLiteral = (value: string): boolean => value.startsWith("{") && closingAt(value, 0) === value.length - 1;
const isCode = (value: string): boolean => REFERENCE.test(value) || SUBSTITUTION.test(value) || isCall(value) || isTypeExpression(value) || isObjectLiteral(value) || PLACEHOLDER.test(value);
const VALUE_MIN = 6;
const VALUE_MAX = 4_096;
const GAP_MAX = 64;
const NAME_MAX = 64;
const RECENT_MAX = 160;
const RECENT_SLACK = 4;
const SEPARATORS = /[A-Za-z0-9_.\-"'](?:[ \t]{0,64}[=:]|>|[ \t])|(?<=[ \t])-[pu](?=[^\s-]|$)/g;
const PASSWORD_TOOLS = /\b(?:mysql|mariadb|mysqldump|mysqladmin|mysqlimport|mysqlshow|mysqlcheck|sshpass)\b/;
const USER_TOOLS = /\b(?:curl|wget)\b/;
const ENV_PREFIX = /^[ \t]*ENV[ \t]+$/;
const AWS_SET_PREFIX = /\baws[ \t]+configure[ \t]+set[ \t]+$/;
const NETRC_CONTEXT = /\bmachine[ \t]+\S/;
const PROBE_NAMES: ReadonlySet<string> = new Set(["name", "key"]);
const NAME_ENDINGS: ReadonlySet<number> = new Set([..."abcdefghijklmnopqrstuvwxyz"].map((c) => c.charCodeAt(0)));
const isNameCode = (c: number): boolean => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95 || c === 46 || c === 45;
const QUOTES: ReadonlySet<string> = new Set(['"', "'", "`"]);
const USER_FLAGS: ReadonlySet<string> = new Set(["u", "user", "proxy-user"]);
const LINE_END = /[\r\n]/g;
const DOUBLE_STOP = /["\\\n]/g;
const BACKTICK_STOP = /[`\\\n]/g;

interface Named { name: string; colon: boolean; flag: boolean; lineStart: boolean; enclose: string; indent: number; userPass: boolean; xml: boolean; toLineEnd: boolean; probe: boolean }
interface Waiting extends Named { gap: number; afterEquals: boolean; backslash: boolean }
interface Inside extends Named { quote: string; value: string; escaped: boolean; quoteSeen: boolean; depth: number; schemeDone: boolean; escapedQuote: boolean; skipping: boolean }
interface Block { indent: number; newlinePending: boolean; atLine: boolean; spaces: string; parts: string[]; size: number; lastNewline: boolean }
export type Segment = { plain: string } | { value: string; hidden: boolean };
export interface Sink { plain(text: string): void; value(text: string, hidden: boolean): void }
class Segments implements Sink {
  readonly list: Segment[] = [];
  plain(text: string): void { if (text) this.list.push({ plain: text }); }
  value(text: string, hidden: boolean): void { this.list.push({ value: text, hidden }); }
}

function judged(named: Named, quote: string, value: string, out: Sink): void {
  if (named.userPass) {
    const colon = value.indexOf(":");
    if (colon < 0) { out.plain(value); return; }
    const pass = value.slice(colon + 1);
    out.plain(value.slice(0, colon + 1));
    out.value(pass, pass !== "" && !REFERENCE.test(pass) && !ONLY_MARKS.test(pass));
    return;
  }
  if (AUTH_NAME.test(named.name) && !quote) {
    const scheme = AUTH_SCHEME.exec(value)?.[0];
    if (scheme) { out.plain(scheme); judged({ ...named, name: "secret" }, quote, value.slice(scheme.length), out); return; }
  }
  const number = NUMBER.test(value);
  const visible = value === "" || (!quote && !number && value.length < VALUE_MIN) || ONLY_MARKS.test(value) || quote === "`" || PLAIN_WORD.test(value) || (!quote && STATUS_WORD.test(value))
    || (number && value.replace(/\D/g, "").length < NUMBER_HIDDEN_DIGITS)
    || (!quote && isCode(value)) || VERSION.test(value) || (!quote && PROSE_WORDS.test(value.trim()) && !PASSPHRASE_NAMES.has(lastKeyWord(named.name)))
    || (!quote && named.colon && PROSE_NAME.test(named.name) && /\s/.test(value.trim()) && PROSE_VERB.test(value));
  out.value(value, !visible);
}

const startsLine = (before: string): boolean => /^[\s{,"'-]*(?:export[ \t]+|set[ \t]+)?["']?$/.test(before);
const QUALIFIERS_BEFORE = /(?:^|[\s"'{,])([A-Za-z_]+)[ \t]+(?:([A-Za-z_]+)[ \t]+)?$/d;
const qualifiersBefore = (ctx: string, k: number): { word: string; at: number }[] => {
  const from = Math.max(0, k + 1 - 2 * (NAME_MAX + GAP_MAX)), m = QUALIFIERS_BEFORE.exec(ctx.slice(from, k + 1));
  return m ? [2, 1].flatMap((g) => (m[g] !== undefined ? [{ word: m[g]!, at: from + m.indices![g]![0] }] : [])) : [];
};
const isLineValue = (v: Named, lineValues: boolean): boolean => v.toLineEnd || (lineValues && v.colon && v.lineStart && !v.flag);
const lineBefore = (ctx: string, at: number): string => { let start = at; while (start > 0 && at - start < RECENT_MAX && ctx[start - 1] !== "\n") start--; return ctx.slice(start, at); };

export class ValueScanner {
  constructor(private readonly lineValues = true) {}
  #recent = "";
  #seen = 0;
  #waiting: Waiting | undefined;
  #inside: Inside | undefined;
  #block: Block | undefined;
  readonly #judged = new Map<string, boolean>();

  #secretName(name: string): boolean {
    let is = this.#judged.get(name);
    if (is === undefined) { is = isSecretKeyName(name); if (this.#judged.size < RECENT_MAX * 16) this.#judged.set(name, is); }
    return is;
  }

  #armed = 0;

  #remember(chunk: string): void {
    this.#recent += chunk;
    if (this.#recent.length > RECENT_MAX * RECENT_SLACK) this.#recent = this.#recent.slice(-RECENT_MAX);
  }

  #named(name: string, more: Partial<Named> = {}): Named {
    return { name, colon: false, flag: false, lineStart: false, enclose: "", indent: 0, userPass: false, xml: false, toLineEnd: false, probe: false, ...more };
  }

  #namedBefore(ctx: string, at: number, sep: string): Named | undefined {
    const armed = this.#armed > 0;
    if (sep === "glued") {
      const letter = ctx[at]!, line = lineBefore(ctx, at - 1);
      if (letter === "p" && PASSWORD_TOOLS.test(line)) return this.#named("password", { flag: true });
      if (letter === "u" && USER_TOOLS.test(line)) return this.#named("user", { flag: true, userPass: true });
      return undefined;
    }
    const spaced = sep === " ";
    let k = at - 1;
    if (!spaced && sep !== ">") while (k >= 0 && at - k <= GAP_MAX && (ctx[k] === " " || ctx[k] === "\t")) k--;
    const close = !spaced && sep !== ">" && (ctx[k] === '"' || ctx[k] === "'") ? ctx[k] : "";
    if (close) k--;
    if (close && ctx[k] === "\\") k--;
    const end = k + 1;
    if (end === 0 || !NAME_ENDINGS.has(ctx.charCodeAt(end - 1) | 32)) return undefined;
    while (k >= 0 && end - k <= NAME_MAX && isNameCode(ctx.charCodeAt(k))) k--;
    if (k + 1 === end || (sep === ">" && ctx[k] !== "<")) return undefined;
    let name = ctx.slice(k + 1, end);
    if (!/^[A-Za-z_]/.test(name.replace(/^-+/, ""))) return undefined;
    if (close && ctx[k] === close) k--;
    if (close && ctx[k] === "\\") k--;
    let bare = name.replace(/^-+/, "");
    const dashes = name.length - bare.length + (ctx[k] === "-" ? (ctx[k - 1] === "-" ? 2 : 1) : 0);
    const flag = dashes >= 1;
    if (spaced) return this.#spacedNamed(ctx, k + 1, bare, dashes);
    const xml = sep === ">";
    const probe = !xml && PROBE_NAMES.has(bare);
    if (armed) this.#armed--;
    const qualified = !probe && !flag && sep === ":" && !this.#secretName(bare) ? qualifiersBefore(ctx, k).find((q) => this.#secretName(q.word)) : undefined;
    const qualifiedName = qualified !== undefined;
    if (qualified) { k = qualified.at - 1; name = bare = qualified.word; }
    else if (!probe && !(armed && bare === "value") && !this.#secretName(bare)) return undefined;
    if (sep === ":" && ctx.startsWith("//", at + 1)) return undefined;
    const before = ctx[k] ?? "";
    let lineStart = false, indent = 0;
    if (sep === ":" && !flag) {
      const prefix = lineBefore(ctx, k + 1 + (name.length - bare.length));
      const known = prefix.length < RECENT_MAX || this.#seen + k < RECENT_MAX;
      lineStart = known && startsLine(prefix);
      indent = prefix.length - prefix.trimStart().length;
    }
    const prose = sep === ":" && lineStart && PROSE_NAME.test(bare);
    return this.#named(probe ? bare : armed && bare === "value" ? "secret" : bare, { colon: sep === ":", flag, lineStart, enclose: !close && QUOTES.has(before) ? before : "", indent, xml, probe, toLineEnd: prose || qualifiedName });
  }

  #spacedNamed(ctx: string, nameAt: number, bare: string, dashes: number): Named | undefined {
    if (dashes >= 2) return USER_FLAGS.has(bare) ? this.#named(bare, { flag: true, userPass: true }) : this.#secretName(bare) ? this.#named(bare, { flag: true }) : undefined;
    if (dashes === 1) {
      if (bare === "u") return this.#named("user", { flag: true, userPass: true });
      if (bare === "p" && PASSWORD_TOOLS.test(lineBefore(ctx, nameAt))) return this.#named("password", { flag: true });
      return undefined;
    }
    const line = lineBefore(ctx, nameAt);
    if (this.#secretName(bare) && ENV_PREFIX.test(line)) return this.#named(bare, { toLineEnd: true });
    if (this.#secretName(bare) && AWS_SET_PREFIX.test(line)) return this.#named(bare, { flag: true });
    if ((bare === "password" || bare === "passwd") && NETRC_CONTEXT.test(ctx.slice(Math.max(0, nameAt - RECENT_MAX), nameAt))) return this.#named(bare, { flag: true });
    return undefined;
  }

  #take(v: Inside, text: string): number {
    if (v.skipping) return text.length;
    const room = VALUE_MAX - v.value.length;
    if (text.length <= room) { v.value += text; return text.length; }
    v.value += text.slice(0, room);
    return room;
  }

  #schemeGoesOn(v: Inside): boolean {
    return !v.schemeDone && !v.quote && AUTH_NAME.test(v.name) && AUTH_SCHEME_WORD.test(v.value);
  }

  #consume(chunk: string, from: number, out: Sink): number {
    const v = this.#inside!;
    let i = from;
    const full = (taken: number, wanted: number): boolean => taken < wanted;
    if (v.quote === "'") {
      for (; i < chunk.length; i++) {
        const c = chunk[i]!;
        if (v.quoteSeen) { v.quoteSeen = false; if (c === "'") { if (full(this.#take(v, "'"), 1)) return this.#overflow(out, i); continue; } this.#finish(v, out); out.plain("'"); return i; }
        if (c === "'") { v.quoteSeen = true; continue; }
        if (c === "\n") { this.#finish(v, out); return i; }
        if (full(this.#take(v, c), 1)) return this.#overflow(out, i);
      }
      return chunk.length;
    }
    if (v.quote) {
      const stop = v.quote === '"' ? DOUBLE_STOP : BACKTICK_STOP;
      while (i < chunk.length) {
        if (v.escaped) {
          v.escaped = false;
          if (v.escapedQuote && chunk[i] === '"') {
            if (!v.skipping) v.value = v.value.slice(0, -1);
            this.#finish(v, out);
            out.plain("\\");
            return i;
          }
          if (full(this.#take(v, chunk[i]!), 1)) return this.#overflow(out, i);
          i++;
          continue;
        }
        stop.lastIndex = i;
        const m = stop.exec(chunk);
        const at = Math.min(m ? m.index : chunk.length, i + VALUE_MAX - v.value.length + 1), wanted = at - i, taken = this.#take(v, chunk.slice(i, at));
        if (full(taken, wanted)) return this.#overflow(out, i + taken);
        if (!m || m.index > at) return chunk.length;
        if (m[0] === "\\") { if (full(this.#take(v, "\\"), 1)) return this.#overflow(out, at); v.escaped = true; i = at + 1; continue; }
        this.#finish(v, out);
        return at;
      }
      return chunk.length;
    }
    if (isLineValue(v, this.lineValues)) {
      LINE_END.lastIndex = i;
      const m = LINE_END.exec(chunk);
      const at = Math.min(m ? m.index : chunk.length, i + VALUE_MAX - v.value.length + 1), taken = this.#take(v, chunk.slice(i, at));
      if (full(taken, at - i)) return this.#overflow(out, i + taken);
      if (!m) return chunk.length;
      this.#finish(v, out);
      return at;
    }
    const stopAt = v.xml ? "<" : "";
    let at = i;
    const limit = Math.min(chunk.length, i + VALUE_MAX - v.value.length + 1);
    for (; at < limit; at++) {
      const c = chunk[at]!;
      if (c === "\n" || c === "\r" || c === stopAt) break;
      if (c === "(" || c === "{" || c === "[") v.depth++;
      else if (c === ")" || c === "}" || c === "]") { if (!v.depth) break; v.depth--; }
      else if (!v.depth && (c === " " || c === "\t" || c === "," || c === ";" || c === v.enclose || (v.enclose && c === "\\"))) {
        if ((c === " " || c === "\t") && this.#schemeGoesOn({ ...v, value: v.value + chunk.slice(i, at) })) {
          const taken = this.#take(v, chunk.slice(i, at + 1));
          if (full(taken, at + 1 - i)) return this.#overflow(out, i + taken);
          v.schemeDone = true;
          i = at + 1;
          continue;
        }
        break;
      }
    }
    const taken = this.#take(v, chunk.slice(i, at));
    if (full(taken, at - i)) return this.#overflow(out, i + taken);
    if (at === chunk.length) return at;
    this.#finish(v, out);
    return at;
  }

  #overflow(out: Sink, at: number): number {
    const v = this.#inside!;
    out.value("", true);
    v.skipping = true;
    v.value = "";
    return at;
  }

  #finish(v: Inside, out: Sink): void {
    this.#inside = undefined;
    if (v.skipping) return;
    if (v.probe) {
      out.plain(v.value);
      if (isSecretKeyName(v.value.trim())) this.#armed = 1;
      return;
    }
    const line = isLineValue(v, this.lineValues);
    const value = v.quote ? v.value : line ? v.value.trimEnd() : v.value;
    const tail = v.value.slice(value.length);
    if (line && BLOCK_INDICATOR.test(value)) {
      this.#block = { indent: v.indent, newlinePending: true, atLine: false, spaces: "", parts: [], size: 0, lastNewline: false };
      out.plain(v.value);
      return;
    }
    judged(v, v.quote, value, out);
    if (tail) out.plain(tail);
  }

  #blockEnd(out: Sink): void {
    const b = this.#block!;
    this.#block = undefined;
    const content = b.parts.join("").replace(/\n$/, "");
    if (b.size) out.value(content || " ", true);
    if (b.lastNewline) out.plain("\n");
    if (b.spaces) out.plain(b.spaces);
  }

  #blockTake(b: Block, text: string): void {
    if (!text) return;
    b.lastNewline = text.endsWith("\n");
    if (b.size < VALUE_MAX) b.parts.push(text.slice(0, VALUE_MAX - b.size));
    b.size += text.length;
  }

  #consumeBlock(chunk: string, from: number, out: Sink): number {
    const b = this.#block!;
    let i = from;
    while (i < chunk.length) {
      const c = chunk[i]!;
      if (b.newlinePending) { if (c === "\n") { out.plain("\n"); b.newlinePending = false; b.atLine = true; } i++; continue; }
      if (b.atLine) {
        if (c === " " || c === "\t") { b.spaces += c; i++; continue; }
        if (c === "\n" || c === "\r") { this.#blockTake(b, b.spaces + c); b.spaces = ""; i++; continue; }
        if (b.spaces.length <= b.indent) { this.#blockEnd(out); return i; }
        this.#blockTake(b, b.spaces);
        b.spaces = "";
        b.atLine = false;
      }
      const newline = chunk.indexOf("\n", i), end = newline < 0 ? chunk.length : newline + 1;
      this.#blockTake(b, chunk.slice(i, end));
      if (newline >= 0) b.atLine = true;
      i = end;
    }
    return i;
  }

  absorbed(chunk: string): boolean {
    const v = this.#inside;
    if (!v || v.quote || (!v.skipping && v.value.length + chunk.length > VALUE_MAX)) return false;
    if (isLineValue(v, this.lineValues)) { if (chunk.includes("\n") || chunk.includes("\r")) return false; }
    else {
      let depth = v.depth;
      const enclose = v.enclose ? v.enclose.charCodeAt(0) : -1, xml = v.xml ? 60 : -1;
      for (let at = 0; at < chunk.length; at++) {
        const c = chunk.charCodeAt(at);
        if (c === 10 || c === 13 || c === xml) return false;
        if (c === 40 || c === 123 || c === 91) depth++;
        else if (c === 41 || c === 125 || c === 93) { if (!depth) return false; depth--; }
        else if (!depth && (c === 32 || c === 9 || c === 44 || c === 59 || c === enclose || (enclose >= 0 && c === 92))) return false;
      }
      v.depth = depth;
    }
    this.#seen += chunk.length;
    if (v.skipping) return true;
    v.value += chunk;
    this.#remember(chunk);
    return true;
  }

  feed(chunk: string, out: Sink): void {
    if (this.#inside && !this.#inside.quoteSeen && !this.#block) {
      const next = this.#consume(chunk, 0, out);
      if (next >= chunk.length && this.#inside) { this.#seen += chunk.length; this.#remember(chunk); return; }
      this.#feedFrom(chunk, next, out);
      return;
    }
    this.#feedFrom(chunk, 0, out);
  }

  #feedFrom(chunk: string, start: number, out: Sink): void {
    const ctx = this.#recent + chunk, base = this.#recent.length;
    let i = start, plainFrom = start;
    const plainTo = (to: number): void => { if (to > plainFrom) out.plain(chunk.slice(plainFrom, to)); plainFrom = to; };
    if (this.#inside?.quoteSeen && chunk && start === 0) {
      const v = this.#inside;
      v.quoteSeen = false;
      if (chunk[0] === "'") { this.#take(v, "'"); i = 1; plainFrom = 1; }
      else { this.#finish(v, out); out.plain("'"); }
    }
    let from = -1;
    while (i < chunk.length) {
      if (this.#block) { plainTo(i); i = this.#consumeBlock(chunk, i, out); plainFrom = i; from = -1; continue; }
      if (this.#inside) { plainTo(i); i = this.#consume(chunk, i, out); plainFrom = i; from = -1; continue; }
      if (this.#waiting) {
        from = -1;
        const w = this.#waiting, c = chunk[i]!;
        if (c === ">" && w.afterEquals && w.gap === 0) { w.afterEquals = false; i++; continue; }
        w.afterEquals = false;
        if ((c === " " || c === "\t") && w.gap < GAP_MAX && !w.backslash) { w.gap++; i++; continue; }
        if (c === "\\" && !w.backslash) { w.backslash = true; i++; continue; }
        const escapedQuote = w.backslash && c === '"';
        if (w.backslash && !escapedQuote) { this.#waiting = undefined; continue; }
        this.#waiting = undefined;
        if (c === "\n" || c === "\r" || (w.flag && !w.colon && c === "-")) continue;
        const quoted = escapedQuote || (QUOTES.has(c) && c !== w.enclose && !w.userPass && !w.xml);
        plainTo(quoted ? i + 1 : i);
        this.#inside = { name: w.name, colon: w.colon, flag: w.flag, lineStart: w.lineStart, enclose: w.enclose, indent: w.indent, userPass: w.userPass, xml: w.xml, toLineEnd: w.toLineEnd, probe: w.probe, quote: quoted ? (escapedQuote ? '"' : c) : "", value: "", escaped: false, quoteSeen: false, depth: 0, schemeDone: false, escapedQuote, skipping: false };
        i = plainFrom;
        continue;
      }
      if (from < 0) from = Math.max(0, base + i - (i === start ? GAP_MAX + 2 : 1));
      SEPARATORS.lastIndex = from;
      const m = SEPARATORS.exec(ctx);
      if (!m) break;
      const sepAt = m.index + m[0].length - 1, sep = ctx[sepAt]!;
      if (sepAt < base + i) { from = m.index + 1; continue; }
      from = -1;
      i = sepAt - base + 1;
      const glued = m[0].length === 2 && m[0][0] === "-";
      const spaced = !glued && (sep === " " || sep === "\t");
      const named = this.#namedBefore(ctx, sepAt, glued ? "glued" : spaced ? " " : sep);
      if (named) this.#waiting = Object.assign(named, { gap: spaced ? 1 : 0, afterEquals: sep === "=", backslash: false });
    }
    if (!this.#inside && !this.#block) plainTo(chunk.length);
    this.#seen += chunk.length;
    this.#recent = ctx.slice(-RECENT_MAX);
  }

  end(out: Sink): void {
    if (this.#block) this.#blockEnd(out);
    const v = this.#inside;
    this.#waiting = undefined;
    if (!v) return;
    const closed = v.quoteSeen;
    this.#finish(v, out);
    if (closed) out.plain("'");
  }
}

function hideSpans(text: string, spans: readonly (readonly [number, number])[], hide: (value: string) => string): string {
  if (!spans.length) return text;
  let out = "", last = 0;
  for (const [from, to] of spans) { if (from < last) continue; out += text.slice(last, from) + hide(text.slice(from, to)); last = to; }
  return out + text.slice(last);
}

function hideShapes(text: string, hide: (value: string) => string): string {
  let shaped = hideSpans(text, shapeMatches(text).map((m) => [m.at, m.at + m.value.length] as const), hide);
  if (shaped.includes("://")) shaped = shaped.replace(ADDRESS_PASSWORD, (_all, head: string, password: string) => `${head}${hide(password)}@`);
  if (shaped.includes("/services/") || shaped.includes("/webhooks/")) shaped = shaped.replace(WEBHOOKS, (_all, head: string, path: string) => `${head}${hide(path)}`);
  return shaped;
}
const shapesIn = (text: string): string[] => [
  ...shapeMatches(text).map((m) => m.value),
  ...(text.includes("://") ? [...text.matchAll(ADDRESS_PASSWORD)].map((m) => m[2]!) : []),
  ...[...text.matchAll(WEBHOOKS)].map((m) => m[2]!),
];
const scanned = (text: string, lineValues = true): Segment[] => { const scanner = new ValueScanner(lineValues), sink = new Segments(); scanner.feed(text, sink); scanner.end(sink); return sink.list; };
const namedValuesIn = (text: string): string[] => {
  const prose = new Set(scanned(text, true).flatMap((s) => ("value" in s && !s.hidden && s.value ? [s.value.trim().split(/\s+/)[0]!] : [])));
  return scanned(text, false).flatMap((s) => ("value" in s && s.hidden && s.value && !prose.has(s.value) ? [s.value] : []));
};

const KEY_BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;
const KEY_END = /-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;
const MARKER_TAIL = 48;
const HOLD_MAX = 2_048;
const UNFINISHED_LOOK = 512;
const UNFINISHED = /(?<![A-Za-z0-9])(?:Bearer[ \t]{1,8}|-----BEGIN[ A-Z0-9-]{0,64})[A-Za-z0-9._~+/=-]{0,400}$|-{1,4}$/;
const SPACE = /\s/;
const SEPARATOR = /[\s/:?&=,;"'()<>{}[\]|]/;
const STARTS: readonly string[] = KEY_SHAPES.flatMap((k) => k.needles);
const ADDRESS_FORMING = /:\/\/|:\/?$/;
const WORD_CHAR = /[A-Za-z0-9]/;

function mayBecomeSecret(word: string): boolean {
  if (ADDRESS_FORMING.test(word) || /^\d{1,10}(?::A?)?$|\d{8,10}:AA/.test(word)) return true;
  for (let at = 0; at < word.length; at++) {
    if (at && WORD_CHAR.test(word[at - 1]!)) continue;
    const rest = word.slice(at);
    if (STARTS.some((start) => rest.startsWith(start) || start.startsWith(rest))) return true;
  }
  return false;
}

const SPACED_STARTS = ["Bearer ", "-----BEGIN "];
function startedTail(text: string): number {
  let most = 0;
  for (const start of SPACED_STARTS) {
    for (let n = Math.min(start.length - 1, text.length); n > most; n--) {
      if (text.endsWith(start.slice(0, n)) && !WORD_CHAR.test(text[text.length - n - 1] ?? "")) { most = n; break; }
    }
  }
  return most;
}

function trailingWord(text: string): number {
  let n = 0;
  while (n < text.length && n <= HOLD_MAX && !SPACE.test(text[text.length - 1 - n]!)) n++;
  return n;
}

function safeCut(text: string): number {
  const latest = text.length - HOLD_MAX;
  for (let at = latest; at > latest - HOLD_MAX && at > 0; at--) if (SEPARATOR.test(text[at - 1]!)) return at;
  return latest;
}

export function redact(text: string, secrets: readonly string[] = secretsNow()): string {
  const r = new Redactor(secrets);
  return r.push(text) + r.end();
}

export function secretInAddress(part: string, secrets: readonly string[] = secretsNow()): boolean {
  return secrets.some((s) => part.includes(s)) || shapeMatches(part).length > 0;
}

export const holdsSecret = (text: string, context: string = text): boolean =>
  redact(text) !== text || [...secretsIn(context), ...secretsIn(text)].some((v) => text.includes(v));

export class Redactor {
  #held = "";
  #inKey = false;
  #forming = false;
  readonly #scanner = new ValueScanner();
  constructor(private readonly secrets: readonly string[] = secretsNow()) {}

  #clean(text: string): string {
    if (!text) return text;
    let out = text;
    for (const s of this.secrets) out = out.split(s).join(HIDDEN);
    return hideShapes(out, () => HIDDEN);
  }

  #undecided(text: string): number {
    const word = trailingWord(text);
    if (word > HOLD_MAX) return text.length - safeCut(text);
    const look = text.slice(-UNFINISHED_LOOK);
    const forming = this.#forming || mayBecomeSecret(text.slice(text.length - word)) ? word : 0;
    let hold = Math.max(forming, startedTail(look), UNFINISHED.exec(look)?.[0].length ?? 0);
    for (const s of this.secrets) {
      for (let n = Math.min(s.length - 1, text.length); n > hold; n--) if (text.endsWith(s.slice(0, n))) { hold = n; break; }
    }
    for (let grown = true; grown && hold > 0 && hold <= HOLD_MAX;) {
      grown = false;
      const start = text.length - hold;
      for (const s of this.secrets) {
        const at = text.indexOf(s, Math.max(0, start - s.length + 1));
        if (at >= 0 && at < start) { hold = text.length - at; grown = true; break; }
      }
    }
    return hold > HOLD_MAX ? text.length - safeCut(text) : hold;
  }

  #plain(chunk: string): string {
    if (this.#forming && this.#held && !/[\s\n]/.test(chunk) && this.#held.length + chunk.length <= HOLD_MAX) { this.#held += chunk; return ""; }
    let text = this.#held + chunk;
    this.#held = "";
    let out = "";
    for (;;) {
      if (this.#inKey) {
        const end = KEY_END.exec(text);
        if (!end) { this.#held = text.slice(-MARKER_TAIL); return out; }
        text = text.slice(end.index + end[0].length);
        this.#inKey = false;
      }
      const begin = KEY_BEGIN.exec(text);
      if (!begin) break;
      out += `${this.#clean(text.slice(0, begin.index))}${HIDDEN}`;
      text = text.slice(begin.index + begin[0].length);
      this.#inKey = true;
    }
    this.#forming = false;
    const hold = this.#undecided(text);
    this.#held = hold ? text.slice(text.length - hold) : "";
    this.#forming = hold > 0 && /^\S+$/.test(this.#held) && mayBecomeSecret(this.#held) && this.#held.length >= 12;
    return out + this.#clean(hold ? text.slice(0, text.length - hold) : text);
  }

  #flush(): string {
    if (this.#inKey) return "";
    const rest = this.#clean(this.#held);
    this.#held = "";
    this.#forming = false;
    return rest;
  }

  readonly #parts: string[] = [];
  readonly #sink: Sink = { plain: (t) => { this.#parts.push(t); }, value: (t, hidden) => { this.#parts.push(hidden ? HIDDEN : t); } };

  #run(read: (sink: Sink) => void): string {
    this.#parts.length = 0;
    read(this.#sink);
    const text = this.#parts.length === 1 ? this.#parts[0]! : this.#parts.join("");
    this.#parts.length = 0;
    return text ? this.#plain(text) : "";
  }

  push(chunk: string): string {
    if (this.#scanner.absorbed(chunk)) return "";
    return this.#run((sink) => this.#scanner.feed(chunk, sink));
  }

  end(): string {
    const out = this.#run((sink) => this.#scanner.end(sink));
    return out + this.#flush();
  }
}

const PEM = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g;
const MARK = /\[hidden:(\d+)\]/g;

const escaped = (w: string): string => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "[ \\t]{1,8}");
const longestFirst = (words: readonly string[]): string[] => [...words].sort((x, y) => y.length - x.length);
const SECRET_WORDS_ALL = longestFirst([...Object.values(PASSWORD_WORDS).flat(), ...SECRET_TOPIC_WORDS]).map(escaped).join("|");
const SPOKEN = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${SECRET_WORDS_ALL})(?![A-Za-z0-9_])[ \\t]{0,8}(?:(?:${longestFirst(LINK_WORDS).map(escaped).join("|")})[ \\t]{0,8})?["'\`]?([^\\s"'\`,;]{6,})`, "giu");
const spokenValue = (value: string): boolean => looksChosen(value) && !VERSION.test(value) && !value.startsWith("-") && !/[([{<$]/.test(value) && !isCode(value) && !IDENTIFIER_WORD.test(value) && !PLAIN_WORD.test(value) && !STATUS_WORD.test(value);
const LOGIN_PAIR = /(?<![\p{L}\p{N}])(?:login|log in|sign in)[ \t]{0,8}:?[ \t]{0,8}[^\s/]{1,64}[ \t]{0,8}\/[ \t]{0,8}([^\s"'`,;]{4,})/giu;
const looksChosen = (v: string): boolean => /[0-9]|[^A-Za-z]/.test(v) || (/[a-z]/.test(v) && /[A-Z]/.test(v));
const CHOSEN_MIN = 6;
const SENTENCE_END = /[.!?:)\]]+$/;
const SECRET_WORDS = /\b(passw(or)?d|passphrase|passcode|pin code|token|api[ _-]?key|secret|credentials?|private key|ssh key|otp|2fa)\b/i;
const URL_SECRET = /[?&](token|key|secret|password)=/i;
const SECRET_PHRASES: readonly string[] = [...new Set([...Object.values(PASSWORD_WORDS).flat(), ...SECRET_TOPIC_WORDS, ...Object.values(MEMORY_WORDS).flatMap((w) => w.secret)].map((w) => w.toLowerCase()))];

export function namesSecret(text: string): boolean {
  const lower = text.toLowerCase();
  return SECRET_WORDS.test(text) || URL_SECRET.test(text) || SECRET_PHRASES.some((w) => lower.includes(w));
}

const PASSWORD_LINE = new RegExp(`^[ \\t]*(?:${longestFirst(Object.values(PASSWORD_WORDS).flat().filter((w) => !/^[A-Za-z_]+$/.test(w))).map(escaped).join("|")})(?:[ \\t]+[\\p{L}_]+)?[ \\t]*[:=：][ \\t]*([^\\n]*\\S)`, "gimu");
const statedLine = (value: string): boolean => !PLAIN_WORD.test(value) && !VERSION.test(value) && !isCode(value) && !/[$`(]/.test(value) && !PROSE_VERB.test(value) && value.length >= VALUE_MIN;

export function secretsIn(text: string): string[] {
  const found = new Set<string>();
  const add = (v: string): void => { if (found.has(v)) return; found.add(v); const bare = v.replace(SENTENCE_END, ""); if (bare !== v && looksChosen(bare)) found.add(bare); };
  for (const m of text.matchAll(PEM)) found.add(m[0]);
  for (const v of shapesIn(text)) found.add(v);
  for (const m of text.matchAll(SPOKEN)) if (!found.has(m[1]!) && spokenValue(m[1]!.replace(SENTENCE_END, ""))) add(m[1]!);
  for (const m of text.matchAll(PASSWORD_LINE)) if (statedLine(m[1]!) && !found.has(m[1]!.split(/\s+/)[0]!)) add(m[1]!);
  for (const m of text.matchAll(LOGIN_PAIR)) add(m[1]!);
  const named = namedValuesIn(text);
  return [...new Set([...[...found].filter((v) => v.length >= CHOSEN_MIN), ...named])].filter((v) => !v.includes(HIDDEN_START)).sort((a, b) => b.length - a.length);
}

const escapedLiteral = (v: string): string => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function hideValues(text: string, values: readonly string[]): string {
  const wanted = [...new Set(values.filter(Boolean))].sort((a, b) => b.length - a.length);
  return wanted.length ? text.replace(new RegExp(wanted.map(escapedLiteral).join("|"), "g"), HIDDEN) : text;
}

const BACK_REFERENCE = new RegExp(`^(?:that's|thats|that is|this is|it's|itu|ini)[ \\t]{1,8}(?:\\S+[ \\t]{1,8}){0,2}?(?:${SECRET_WORDS_ALL})(?![\\p{L}\\p{N}_])`, "iu");
const SENTENCES = /[^.!?\n]+[.!?]*/g;

function namedBack(text: string): string[] {
  const said = [...text.matchAll(SENTENCES)].map((m) => m[0].replace(/[.!?]+$/, "").trim()).filter(Boolean);
  return said.flatMap((sentence, i) => {
    if (!i || !BACK_REFERENCE.test(sentence)) return [];
    const value = said[i - 1]!.split(/\s+/).reverse().find((w) => w.length >= CHOSEN_MIN && /\d/.test(w) && spokenValue(w));
    return value ? [value] : [];
  });
}

export function hideSecrets(text: string, known: readonly string[] = []): string {
  const safe = redact(text);
  return hideValues(safe, [...secretsIn(safe), ...namedBack(safe), ...known]);
}

export function hideIn(value: unknown, hide: (text: string) => string, bytes?: ByteFields): unknown {
  if (typeof value === "string") return hide(value);
  if (Array.isArray(value)) {
    const out = value.map((v) => hideIn(v, hide, bytes));
    return out.every((v, n) => v === value[n]) ? value : out;
  }
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value);
  const out = entries.map(([k, v]) => [k, bytes && k === bytes.field && typeof v === "string" ? v : hideIn(v, hide, k === bytes?.freeForm ? undefined : bytes)] as const);
  return out.every(([, v], n) => v === entries[n]![1]) ? value : Object.fromEntries(out);
}

const stringsIn = (value: unknown): string[] =>
  typeof value === "string" ? [value] : Array.isArray(value) ? value.flatMap(stringsIn) : value && typeof value === "object" ? Object.values(value).flatMap(stringsIn) : [];

export const holdsHiddenMark = (value: unknown): boolean => stringsIn(value).some((t) => t.includes(HIDDEN));

export const hideSecretsIn = <T>(value: T, known: readonly string[] = [], bytes?: ByteFields): T => hideIn(value, (t) => hideSecrets(t, known), bytes) as T;

export function hideInItems<T extends object>(items: readonly T[]): T[] {
  const known = [...new Set(items.flatMap(stringsIn).flatMap((t) => secretsIn(t)))].sort((a, b) => b.length - a.length);
  return items.map((i) => hideSecretsIn(i, known));
}

export interface Hidden { text: string; count: number }

export class Vault {
  readonly #ids = new Map<string, number>();
  readonly #values: string[] = [];

  #mark(value: string): string {
    let id = this.#ids.get(value);
    if (id === undefined) { id = this.#values.push(value); this.#ids.set(value, id); }
    return `[hidden:${id}]`;
  }

  hide(text: string, secrets: readonly string[] = secretsNow()): Hidden {
    let count = 0;
    const take = (value: string): string => { count++; return this.#mark(value); };
    const known = (part: string): string => {
      let out = part;
      for (const s of secrets) {
        const parts = out.split(s);
        if (parts.length > 1) { count += parts.length - 1; out = parts.join(this.#mark(s)); }
      }
      return hideShapes(out, take);
    };
    const out = scanned(text.replace(PEM, (m) => take(m))).map((seg) => ("plain" in seg ? known(seg.plain) : seg.hidden ? take(seg.value) : known(seg.value))).join("");
    return { text: out, count };
  }

  restore(text: string): { text: string; unknown: string[] } {
    const unknown: string[] = [];
    const out = text.replace(MARK, (m, n: string) => this.#values[Number(n) - 1] ?? (unknown.push(m), m));
    if (/\[hidden\](?!:)/.test(out)) unknown.push("[hidden]");
    return { text: out, unknown };
  }
}
