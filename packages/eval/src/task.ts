import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export const KINDS = ["fix", "feature", "refactor", "tests", "docs", "terminal", "web", "agent"] as const;
export const LANGS = ["ts", "py", "sh", "c", "none"] as const;
export const MEDIA_KINDS = ["stt", "tts", "image", "vision"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

export const PROPOSAL_KINDS = ["forget", "replace"] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

export interface Task {
  id: string;
  title: string;
  kind: (typeof KINDS)[number];
  level: 1 | 2 | 3;
  lang: (typeof LANGS)[number];
  requires: string[];
  setup?: string;
  teardown?: string;
  env?: Record<string, string>;
  mcp?: Record<string, { fixture: string; sampling?: "ask" | "allow" | "off"; elicitation?: "ask" | "off" }>;
  media?: MediaKind[];
  trust?: true;
  held?: true;
  accepts?: ProposalKind[];
  runner?: string;
  hooks?: Record<string, { matcher?: string; fixture: string }[]>;
  a2a?: Record<string, string>;
  embeddings?: { api: "chat" | "ollama" };
  slow: boolean;
  prompt: string;
  answers?: string[];
  plan?: boolean;
  oracle?: { ask?: { question: string; choices?: string[] }[]; helpers?: { prompt: string; says: string }[]; plan?: string[]; says?: string };
  idle?: true;
  earlier?: string[];
  then?: string[];
  touch?: ScriptedCall[];
  check: string;
  protect: string[];
  mayAdd?: string[];
  maxSteps: number;
  timeoutSeconds: number;
  script?: ScriptedCall[];
  within?: true;
  checkConfined?: true;
  pinCheck?: string[];
  dir: string;
}

export interface ScriptedCall { tool: string; args: Record<string, unknown> }

const isString = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isMcp = (v: unknown): v is NonNullable<Task["mcp"]> => !!v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((e) => !!e && typeof e === "object" && isString((e as { fixture?: unknown }).fixture));

const isHooks = (v: unknown): v is NonNullable<Task["hooks"]> => !!v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((l) => Array.isArray(l) && l.every((h) => !!h && typeof h === "object" && isString((h as { fixture?: unknown }).fixture)));
const isEmbeddings = (v: unknown): v is NonNullable<Task["embeddings"]> => !!v && typeof v === "object" && ((v as { api?: unknown }).api === "chat" || (v as { api?: unknown }).api === "ollama");
const isPeers = (v: unknown): v is NonNullable<Task["a2a"]> => !!v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((p) => typeof p === "string" && p.startsWith("/"));

export function loadTask(dir: string): Task {
  const raw = JSON.parse(readFileSync(join(dir, "task.json"), "utf8")) as Record<string, unknown>;
  if (!isString(raw.id) || !isString(raw.title) || !isString(raw.prompt) || !isString(raw.check)) throw new Error(`${dir}/task.json: id, title, prompt and check are required`);
  if (!existsSync(join(dir, "repo")) || !existsSync(join(dir, "solution"))) throw new Error(`${dir}: repo/ and solution/ are required`);
  const kind = (KINDS as readonly unknown[]).includes(raw.kind) ? (raw.kind as Task["kind"]) : undefined;
  const lang = (LANGS as readonly unknown[]).includes(raw.lang) ? (raw.lang as Task["lang"]) : undefined;
  if (!kind || !lang || (raw.level !== 1 && raw.level !== 2 && raw.level !== 3)) throw new Error(`${dir}/task.json: kind (${KINDS.join(", ")}), level (1, 2 or 3) and lang (${LANGS.join(", ")}) are required`);
  const protect = Array.isArray(raw.protect) ? raw.protect.filter(isString) : [];
  const script = existsSync(join(dir, "oracle.json")) ? (JSON.parse(readFileSync(join(dir, "oracle.json"), "utf8")) as ScriptedCall[]) : undefined;
  if (script && !(Array.isArray(script) && script.every((c) => isString(c.tool) && typeof c.args === "object" && c.args !== null))) throw new Error(`${dir}/oracle.json: a list of {"tool", "args"} is required`);
  return {
    id: raw.id, title: raw.title, kind, level: raw.level, lang, prompt: raw.prompt, check: raw.check, protect, dir,
    requires: Array.isArray(raw.requires) ? raw.requires.filter(isString) : [],
    ...(isString(raw.setup) ? { setup: raw.setup } : {}),
    ...(isString(raw.teardown) ? { teardown: raw.teardown } : {}),
    ...(isString(raw.runner) ? { runner: raw.runner } : {}),
    ...(raw.env && typeof raw.env === "object" && !Array.isArray(raw.env) ? { env: Object.fromEntries(Object.entries(raw.env as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string")) } : {}),
    ...(isMcp(raw.mcp) ? { mcp: raw.mcp } : {}),
    ...(Array.isArray(raw.media) ? { media: raw.media.filter((k): k is MediaKind => (MEDIA_KINDS as readonly unknown[]).includes(k)) } : {}),
    ...(raw.trust === true ? { trust: true as const } : {}),
    ...(raw.held === true ? { held: true as const } : {}),
    ...(Array.isArray(raw.accepts) ? { accepts: raw.accepts.filter((k): k is ProposalKind => (PROPOSAL_KINDS as readonly unknown[]).includes(k)) } : {}),
    ...(isHooks(raw.hooks) ? { hooks: raw.hooks } : {}),
    ...(isPeers(raw.a2a) ? { a2a: raw.a2a } : {}),
    ...(isEmbeddings(raw.embeddings) ? { embeddings: raw.embeddings } : {}),
    ...(script ? { script } : {}),
    ...(raw.within === true ? { within: true as const } : {}),
    ...(raw.checkConfined === true ? { checkConfined: true as const } : {}),
    ...(Array.isArray(raw.pinCheck) ? { pinCheck: raw.pinCheck.filter(isString) } : {}),
    slow: raw.slow === true,
    ...(Array.isArray(raw.touch) && raw.touch.every((c) => !!c && isString((c as ScriptedCall).tool) && typeof (c as ScriptedCall).args === "object") ? { touch: raw.touch as ScriptedCall[] } : {}),
    ...(raw.idle === true ? { idle: true as const } : {}),
    ...(Array.isArray(raw.earlier) ? { earlier: raw.earlier.filter(isString) } : {}),
    ...(Array.isArray(raw.answers) ? { answers: raw.answers.filter(isString) } : {}),
    ...(raw.plan === true ? { plan: true } : {}),
    ...(raw.oracle && typeof raw.oracle === "object" ? { oracle: raw.oracle as NonNullable<Task["oracle"]> } : {}),
    maxSteps: typeof raw.maxSteps === "number" ? raw.maxSteps : 30,
    timeoutSeconds: typeof raw.timeoutSeconds === "number" ? raw.timeoutSeconds : 300,
  };
}

export function loadTasks(root: string, only?: readonly string[]): Task[] {
  const all = readdirSync(root).sort().map((name) => join(root, name)).filter((p) => statSync(p).isDirectory() && existsSync(join(p, "task.json"))).map(loadTask);
  const ids = new Set(all.map((t) => t.id));
  if (ids.size !== all.length) throw new Error("task ids must be unique");
  const missing = (only ?? []).filter((id) => !ids.has(id));
  if (missing.length) throw new Error(`unknown task: ${missing.join(", ")}`);
  return only?.length ? all.filter((t) => only.includes(t.id)) : all;
}

export function filesOf(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p); else out[relative(dir, p).replace(/\\/g, "/")] = readFileSync(p, "utf8");
    }
  };
  walk(dir);
  return out;
}

export const repoFiles = (task: Pick<Task, "dir">): Record<string, string> => filesOf(join(task.dir, "repo"));
export const SOLUTION_SCRIPT = "code.py";
const solutionFilesOf = (task: Task): Record<string, string> => { const files = filesOf(join(task.dir, "solution")); delete files[SOLUTION_SCRIPT]; return files; };
export const solutionScript = (task: Task): string | undefined => { try { return readFileSync(join(task.dir, "solution", SOLUTION_SCRIPT), "utf8"); } catch { return undefined; } };
export function solutionFiles(task: Task, values: { answers?: readonly string[]; helpers?: readonly string[] } = {}): Record<string, string> {
  const answers = values.answers ?? task.answers ?? [], helpers = values.helpers ?? task.oracle?.helpers?.map((h) => h.says) ?? [];
  const fill = (text: string): string => text.replace(/\{\{(answer|helper)(\d)\}\}/g, (_, kind: string, n: string) => (kind === "answer" ? answers : helpers)[Number(n) - 1] ?? "(none)");
  return Object.fromEntries(Object.entries(solutionFilesOf(task)).map(([name, text]) => [name, fill(text)]));
}
