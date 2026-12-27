import { EFFORTS, MOST_STOP_WAIT_S, PERM_MODES, SESSION_KINDS, type Effort, type PermMode, type SessionKind } from "@navvied/protocol";

export type CommandName = "run" | "chat" | "serve" | "web" | "models" | "checkpoints" | "restore" | "init" | "update" | "doctor" | "help" | "version" | "guard" | "schedule" | "acp" | "plugin" | "a2a" | "engine" | "trust";
const COMMANDS: readonly CommandName[] = ["run", "chat", "serve", "web", "models", "checkpoints", "restore", "init", "update", "doctor", "help", "version", "guard", "schedule", "acp", "plugin", "a2a", "engine", "trust"];

export interface Options {
  mode?: PermMode;
  model?: string;
  effort?: Effort;
  cwd?: string;
  session?: string;
  colleague?: string;
  kind?: SessionKind;
  providers?: boolean;
  sandboxed?: boolean;
  json: boolean;
  schema?: string;
  answers?: string[][];
  last?: boolean;
  yes: boolean;
  trust?: boolean;
  off?: boolean;
  thinking: boolean;
  maxSteps?: number;
  config?: string;
  color?: boolean;
  http?: boolean;
  a2a?: boolean;
  port?: number;
  host?: string;
  web?: string;
  allowOrigins?: string[];
  site?: string;
  readyLine?: boolean;
  whenIdle?: boolean;
  keep?: boolean;
  envFromStdin?: boolean;
  waitSeconds?: number;
}

export type ParseResult =
  | { ok: true; command: CommandName; prompt: string | undefined; options: Options }
  | { ok: false; error: string };

const fail = (error: string): ParseResult => ({ ok: false, error });

const VALUE_FLAGS = new Set(["mode", "model", "effort", "cwd", "session", "schema", "answers", "max-steps", "config", "port", "host", "web", "allow-origin", "site", "kind", "wait"]);
const BOOLEAN_FLAGS = new Set(["keep", "env-from-stdin", "when-idle", "last", "json", "yes", "thinking", "no-color", "color", "stdio", "http", "a2a", "help", "version", "ready-line", "sandboxed", "trust", "off"]);
const TAKE_WORDS: ReadonlySet<CommandName> = new Set(["run", "schedule", "plugin", "a2a", "chat", "restore", "update", "engine", "trust"]);
const SHORT: Record<string, string> = { h: "help", v: "version", m: "model", y: "yes" };

export function parseArgs(argv: readonly string[]): ParseResult {
  const options: Options = { json: false, yes: false, thinking: false };
  const positional: string[] = [];
  let command: CommandName | undefined;
  let help = false, version = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--") { positional.push(...argv.slice(i + 1)); break; }
    if (!arg.startsWith("-") || arg === "-") {
      if (!command && positional.length === 0 && (COMMANDS as readonly string[]).includes(arg)) command = arg as CommandName;
      else positional.push(arg);
      continue;
    }

    let name = arg.replace(/^--?/, ""), inline: string | undefined;
    const eq = name.indexOf("=");
    if (eq >= 0) { inline = name.slice(eq + 1); name = name.slice(0, eq); }
    if (!arg.startsWith("--")) { const long = SHORT[name]; if (!long) return fail(`unknown option "${arg}"`); name = long; }

    if (BOOLEAN_FLAGS.has(name)) {
      if (inline !== undefined) return fail(`option --${name} does not take a value`);
      switch (name) {
        case "json": options.json = true; break;
        case "last": options.last = true; break;
        case "yes": options.yes = true; break;
        case "trust": options.trust = true; break;
        case "off": options.off = true; break;
        case "thinking": options.thinking = true; break;
        case "no-color": options.color = false; break;
        case "color": options.color = true; break;
        case "help": help = true; break;
        case "version": version = true; break;
        case "ready-line": options.readyLine = true; break;
        case "env-from-stdin": options.envFromStdin = true; break;
        case "keep": options.keep = true; break;
        case "when-idle": options.whenIdle = true; break;
        case "http": options.http = true; break;
        case "a2a": options.a2a = true; break;
        case "sandboxed": options.sandboxed = true; break;
        case "stdio": break;
        case "http": options.http = true; break;
      }
      continue;
    }
    if (!VALUE_FLAGS.has(name)) return fail(`unknown option "--${name}"`);
    const value = inline ?? argv[++i];
    if (value === undefined || (inline === undefined && value.startsWith("--"))) return fail(`option --${name} needs a value`);

    switch (name) {
      case "mode":
        if (!PERM_MODES.includes(value as PermMode)) return fail(`--mode must be one of ${PERM_MODES.join(", ")}`);
        options.mode = value as PermMode; break;
      case "effort":
        if (!EFFORTS.includes(value as Effort)) return fail(`--effort must be one of ${EFFORTS.join(", ")}`);
        options.effort = value as Effort; break;
      case "max-steps": {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1) return fail("--max-steps must be a positive whole number");
        options.maxSteps = n; break;
      }
      case "wait": {
        const seconds = Number(value);
        if (!Number.isInteger(seconds) || seconds < 0 || seconds > MOST_STOP_WAIT_S) return fail(`--wait must be a whole number of seconds, at most ${MOST_STOP_WAIT_S}`);
        options.waitSeconds = seconds; break;
      }
      case "model": options.model = value; break;
      case "kind":
        if (!SESSION_KINDS.includes(value as SessionKind)) return fail(`--kind must be one of ${SESSION_KINDS.join(", ")}`);
        options.kind = value as SessionKind; break;
      case "cwd": options.cwd = value; break;
      case "session": options.session = value; break;
      case "schema": options.schema = value; break;
      case "answers": {
        let list: unknown;
        try { list = JSON.parse(value); } catch { list = undefined; }
        if (!Array.isArray(list) || list.some((a) => typeof a !== "string" && !(Array.isArray(a) && a.every((x) => typeof x === "string")))) return fail('--answers must be a JSON list of answers, each a word or a list of words, such as ["Postgres", ["a", "b"]]');
        options.answers = list.map((a) => (Array.isArray(a) ? a as string[] : [a as string])); break;
      }
      case "config": options.config = value; break;
      case "port": {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 0 || n > 65535) return fail("--port must be a whole number from 0 to 65535");
        options.port = n; break;
      }
      case "host": options.host = value; break;
      case "web": options.web = value; break;
      case "site": options.site = value; break;
      case "allow-origin": options.allowOrigins = [...(options.allowOrigins ?? []), value]; break;
    }
  }

  if (help) return { ok: true, command: "help", prompt: undefined, options };
  if (version) return { ok: true, command: "version", prompt: undefined, options };
  if (!command) {
    if (positional.length) return fail(`unknown command "${positional[0]}" (try: navvied --help)`);
    command = "chat";
  }
  const text = positional.join(" ").trim();
  if (text && !TAKE_WORDS.has(command)) return fail(`"${command}" does not take arguments`);
  if (options.trust && command !== "run") return fail("--trust works only with navvied run");
  if (options.off && command !== "trust") return fail("--off works only with navvied trust");
  return { ok: true, command, prompt: text || undefined, options };
}
