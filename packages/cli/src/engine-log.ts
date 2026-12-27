import { appendFileSync, createReadStream, mkdirSync, readFileSync, statSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { format } from "node:util";
import { ChildEnv, onSecretsRegistered, registerSecrets, secretsNow, spawn, type EngineLogEntry } from "@navvied/engine";
import { engineLogPath, stateSecretFiles, type Env } from "./config.ts";

const SAFE_VALUE = /^[\w.:@/-]+$/;

const valueOf = (value: unknown): string => {
  const text = String(value);
  return SAFE_VALUE.test(text) ? text : JSON.stringify(text);
};

export function engineLogLine(entry: EngineLogEntry, at: Date): string {
  const { at: what, ...fields } = entry;
  return `${at.toISOString()} ${what} ${Object.entries(fields).map(([name, value]) => `${name}=${valueOf(value)}`).join(" ")}\n`;
}

const withoutSecrets = (line: string, known: readonly string[]): string => known.reduce((text, secret) => text.split(secret).join(HIDDEN), line);
const HIDDEN = "[hidden]";

export const engineLog = (out: { write(text: string): void }, now: () => Date = () => new Date(), env: Record<string, string | undefined> = process.env) => (entry: EngineLogEntry): void => { out.write(withoutSecrets(engineLogLine(entry, now()), knownSecrets(env))); };

export const redacting = (out: { write(text: string): void }, env: Env): { write(text: string): void } => ({ write: (text) => { out.write(withoutSecrets(text, knownSecrets(env))); } });

const HELD_MOST = 64 * 1024;
export const LOG_KEPT = "NAVVIED_LOG_KEPT";
const KEEPER_WATCH = 3;
const ERROR_OUTPUT = 2;
const SECRET_MARK = "\u0000navvied-secret\u0000";
export const KEEPER_GONE_EXIT = 75;
export const STOP_WAIT_MS = 10_000;
const STOP_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;

export class LineRedactor {
  #held = "";
  constructor(private readonly out: (text: string) => void, private readonly env: Env) {}
  write(text: string): void {
    const known = knownSecrets(this.env), held = withoutSecrets(this.#held + text, known);
    const cut = held.length > HELD_MOST ? held.length - startedSecret(held, known) : held.lastIndexOf("\n") + 1;
    this.#held = held.slice(cut);
    if (cut > 0) this.out(held.slice(0, cut));
  }
  end(): void { if (this.#held) this.out(withoutSecrets(this.#held, knownSecrets(this.env))); this.#held = ""; }
}

const startedSecret = (text: string, known: readonly string[]): number => Math.max(0, ...known.map((secret) => { for (let n = Math.min(secret.length - 1, text.length); n > 0; n--) if (text.endsWith(secret.slice(0, n))) return n; return 0; }));

export const secretFrame = (values: readonly string[]): string => values.map((v) => `${SECRET_MARK}${JSON.stringify(v)}\n`).join("");
const unsealed = (line: string): string | undefined => { try { const v: unknown = JSON.parse(line); return typeof v === "string" ? v : undefined; } catch { return undefined; } };
const markStartAtEnd = (text: string): number => { for (let n = Math.min(SECRET_MARK.length - 1, text.length); n > 0; n--) if (SECRET_MARK.startsWith(text.slice(-n))) return n; return 0; };

export class SecretFrames {
  #held = "";
  constructor(private readonly text: (part: string) => void) {}
  push(chunk: string): void {
    let rest = this.#held + chunk;
    this.#held = "";
    for (;;) {
      const at = rest.indexOf(SECRET_MARK);
      if (at < 0) { const kept = markStartAtEnd(rest); this.#pass(rest.slice(0, rest.length - kept)); this.#held = rest.slice(rest.length - kept); return; }
      this.#pass(rest.slice(0, at));
      const end = rest.indexOf("\n", at + SECRET_MARK.length);
      if (end < 0) { this.#held = rest.slice(at); if (this.#held.length > HELD_MOST) this.end(); return; }
      const secret = unsealed(rest.slice(at + SECRET_MARK.length, end));
      if (secret !== undefined) registerSecrets([secret]);
      rest = rest.slice(end + 1);
    }
  }
  end(): void { this.#pass(this.#held); this.#held = ""; }
  #pass(part: string): void { if (part) this.text(part); }
}

export function keepEngineLog(command: readonly string[], env: Env, out: (text: string) => void = (text) => { process.stderr.write(text); }, stopWaitMs = STOP_WAIT_MS): Promise<number> {
  const [program, ...args] = command;
  const child = spawn(program!, args, { stdio: ["inherit", "inherit", "pipe", "pipe"], env: ChildEnv.forNavvied(env as NodeJS.ProcessEnv).with({ [LOG_KEPT]: "1" }), detached: process.platform !== "win32", windowsHide: true });
  const lines = new LineRedactor(out, env), frames = new SecretFrames((text) => { lines.write(text); });
  child.stderr!.setEncoding("utf8");
  child.stderr!.on("data", (text: string) => { frames.push(text); });
  let killing: ReturnType<typeof setTimeout> | undefined;
  const forward = (signal: NodeJS.Signals): void => {
    child.kill(signal);
    killing ??= setTimeout(() => { lines.write(`navvied's engine did not stop within ${stopWaitMs / 1000} s of ${signal}, so it was killed.\n`); child.kill("SIGKILL"); }, stopWaitMs);
  };
  for (const signal of STOP_SIGNALS) process.on(signal, forward);
  return new Promise((done) => {
    const finish = (code: number, signal: NodeJS.Signals | null): void => {
      clearTimeout(killing);
      frames.end();
      lines.end();
      for (const s of STOP_SIGNALS) process.off(s, forward);
      if (signal && signal !== "SIGKILL" && process.platform !== "win32") { process.kill(process.pid, signal); return; }
      done(code);
    };
    child.once("error", (error) => { lines.write(`navvied's engine could not be started: ${error.message}\n`); finish(1, null); });
    child.once("close", (code, signal) => { if (signal) lines.write(`navvied's engine ended by ${signal}.\n`); finish(code ?? 1, signal); });
  });
}

let ownHidden = false;

type Write = (chunk: string | Uint8Array, ...rest: unknown[]) => boolean;
const TRACE_FRAMES_SKIPPED = 2;
const ENGINE_FAILED_EXIT = 1;

function heldWriter(stream: NodeJS.WriteStream, env: Env): (text: string) => void {
  const write = stream.write.bind(stream) as Write, decoder = new StringDecoder("utf8");
  let pass: { done: ((error?: Error | null) => void) | undefined; result: boolean; wrote: boolean } = { done: undefined, result: true, wrote: false };
  const lines = new LineRedactor((text) => { pass.wrote = true; pass.result = pass.done ? write(text, pass.done) : write(text); }, env);
  const through = (text: string, done?: (error?: Error | null) => void): boolean => {
    pass = { done, result: true, wrote: false };
    lines.write(text);
    if (!pass.wrote && done) queueMicrotask(() => done());
    return pass.result;
  };
  stream.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => through(typeof chunk === "string" ? chunk : decoder.write(Buffer.from(chunk)), rest.find((r): r is (error?: Error | null) => void => typeof r === "function"))) as typeof stream.write;
  process.once("exit", () => { lines.write(decoder.end()); lines.end(); });
  return (text) => { through(text); };
}

export function hideOwnOutput(env: Env): void {
  if (ownHidden) return;
  ownHidden = true;
  const toError = heldWriter(process.stderr, env), toOut = heldWriter(process.stdout, env);
  for (const name of ["error", "warn"] as const) console[name] = (...said: unknown[]) => { toError(`${format(...said)}\n`); };
  for (const name of ["log", "info", "debug"] as const) console[name] = (...said: unknown[]) => { toOut(`${format(...said)}\n`); };
  console.trace = (...said: unknown[]) => { toError(`Trace: ${format(...said)}\n${(new Error().stack ?? "").split("\n").slice(TRACE_FRAMES_SKIPPED).join("\n")}\n`); };
  const failed = (what: string) => (error: unknown): void => { toError(`navvied's engine failed (${what}): ${error instanceof Error ? error.stack ?? error.message : format(error)}\n`); process.exit(ENGINE_FAILED_EXIT); };
  process.on("uncaughtException", failed("an error nothing caught"));
  process.on("unhandledRejection", failed("a promise nothing handled"));
}

const KEEPER_GONE = `engine stopped (exit ${KEEPER_GONE_EXIT}): its log writer ended`;

const lastWord = (env: Env): boolean => { try { mkdirSync(dirname(engineLogPath(env)), { recursive: true, mode: 0o700 }); appendFileSync(engineLogPath(env), `${new Date().toISOString()} ${KEEPER_GONE}\n`, { mode: 0o600 }); return true; } catch { return false; } };

export function tellTheKeeper(env: Env): void {
  if (env[LOG_KEPT] !== "1") return;
  delete env[LOG_KEPT];
  delete process.env[LOG_KEPT];
  const gone = (): never => { lastWord(env); return process.exit(KEEPER_GONE_EXIT); };
  const tell = (values: readonly string[]): void => { try { writeSync(ERROR_OUTPUT, secretFrame(values)); } catch { gone(); } };
  tell(secretsNow(env));
  onSecretsRegistered(tell);
  const watch = createReadStream("", { fd: KEEPER_WATCH, autoClose: false });
  watch.once("end", gone).once("close", gone).once("error", gone);
  watch.resume();
}

const SECRET_LEAST = 12;
const leaves = (value: unknown): string[] => (typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(leaves) : []);
const valuesIn = (text: string): string[] => { try { return leaves(JSON.parse(text)); } catch { return [text.trim()]; } };

const stamps = new Map<string, string>();
const stampOf = (file: string): string | undefined => { try { const s = statSync(file); return `${s.mtimeMs}:${s.size}`; } catch { return undefined; } };

export function registerStateSecrets(env: Env): void {
  for (const file of stateSecretFiles(env)) {
    const stamp = stampOf(file);
    if (stamp === undefined || stamps.get(file) === stamp) continue;
    stamps.set(file, stamp);
    let text: string;
    try { text = readFileSync(file, "utf8"); } catch { continue; }
    registerSecrets(valuesIn(text).filter((v) => v.length >= SECRET_LEAST && !/\s/.test(v)));
  }
}

const knownSecrets = (env: Env): string[] => { registerStateSecrets(env); return secretsNow(env); };
