import { TestDevices } from "./test-devices.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Command, EngineEvent } from "@navvied/protocol";
import { Engine, stopAllJobs, type EngineOptions } from "../src/index.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";
import { waitUntil } from "../../protocol/test/support/test-end.ts";
import { estimateTokens } from "../src/context.ts";
import type { ModelRequest, Provider, StreamHandlers, ToolCall } from "../src/types.ts";

const textOfMessage = (m: { content?: string | { type: string; text?: string }[] }): string => (typeof m.content === "string" ? m.content : (m.content ?? []).map((p) => p.text ?? "").join(""));
export const toldTo = (q: ModelRequest): string => [q.system, ...q.messages.filter((m) => m.context).map(textOfMessage)].join("\n\n");
export const toldSince = (q: ModelRequest, from: number): string => [q.system, ...q.messages.slice(from).filter((m) => m.context).map(textOfMessage)].join("\n\n");

export interface Step {
  text?: string;
  /** Reasoning shown before the answer. */
  thought?: string;
  calls?: { name: string; args?: unknown; rawArgs?: string; id?: string }[];
  /** Hold the reply this long (abortable) before answering. */
  delayMs?: number;
  /** Fail the request. */
  fail?: string;
  error?: Error;
  /** Says this, then the connection drops the way Bun reports it (code ECONNRESET). */
  cutAfter?: string;
  cache?: { read: number; write: number };
  finish?: string;
  hold?: Promise<void>;
  status?: number;
}

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) return reject(new DOMException("aborted", "AbortError"));
  const t = setTimeout(resolve, ms);
  signal.addEventListener("abort", () => { clearTimeout(t); reject(new DOMException("aborted", "AbortError")); }, { once: true });
});

/** A provider that answers from a script instead of a model. Records every request it receives. */
export class ScriptedProvider implements Provider {
  requests: ModelRequest[] = [];
  summaries: string[] = [];
  summaryFails = false;
  host: string | undefined;
  constructor(private script: (req: ModelRequest, n: number) => Step) {}

  async stream(req: ModelRequest, signal: AbortSignal, on: StreamHandlers) {
    const n = this.requests.length;
    this.requests.push(structuredClone(req));
    if (this.host) on.calling?.({ model: "scripted", host: this.host });
    const step = this.script({ ...req, messages: req.messages.filter((m) => !m.context) }, n);
    if (step.delayMs) {
      if (step.text) { on.text(step.text.split(" ")[0] ?? ""); }
      await sleep(step.delayMs, signal);
    }
    if (step.error) throw step.error;
    if (step.fail) throw Object.assign(new Error(step.fail), step.status ? { status: step.status } : {});
    if (step.cutAfter !== undefined) { if (step.cutAfter) on.text(step.cutAfter); throw Object.assign(new Error("The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()"), { code: "ECONNRESET" }); }
    if (step.thought) on.thought(step.thought);
    if (step.text) for (const [i, w] of step.text.split(" ").entries()) { signal.throwIfAborted(); on.text((i ? " " : "") + w); }
    signal.throwIfAborted();
    const calls: ToolCall[] = (step.calls ?? []).map((c, i) => ({ id: c.id ?? `call_${n}_${i}`, name: c.name, arguments: c.rawArgs ?? JSON.stringify(c.args ?? {}) }));
    for (const c of calls) { on.toolStarted(c.id, c.name); for (let i = 0; i < c.arguments.length; i += 40) { on.toolWriting?.(c.arguments.slice(i, i + 40)); signal.throwIfAborted(); } on.toolWritten?.(c); }
    if (step.hold) await Promise.race([step.hold, new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true }))]);
    return { content: step.text ?? "", calls, finish: step.finish ?? (calls.length ? "tool_calls" : "stop"), usage: { prompt: estimateTokens(req.messages), completion: 10, ...(step.cache ? { cacheRead: step.cache.read, cacheWrite: step.cache.write } : {}) } };
  }

  async complete(_system: string, user: string, _signal?: AbortSignal): Promise<string> {
    if (this.summaryFails) throw new Error("summary unavailable");
    this.summaries.push(user);
    return "SUMMARY of the work so far";
  }
}

export interface Rig {
  devices: TestDevices;
  engine: Engine;
  provider: ScriptedProvider;
  events: EngineEvent[];
  dir: string;
  /** Send a command and wait until the engine is idle. */
  turn(cmd: Command, timeoutMs?: number): Promise<EngineEvent[]>;
  send(cmd: Command): void;
  of<K extends EngineEvent["ev"]>(ev: K, from?: number): Extract<EngineEvent, { ev: K }>[];
  text(from?: number): string;
  /**
   * Settles with the event that makes `pred` true (at once when it already is). No clock of its own: how long a program takes to start
   * and print is the computer's business, and only the test's own limit ends a wait for something that never comes.
   */
  when(pred: () => boolean): Promise<void>;
  cleanup(): void;
}

const made: string[] = [];
const open: Engine[] = [];
/** Closes the engines that were made, waits until what they started has exited, then removes their folders. */
export { HOOK_MS };
export const cleanupAll = hook("the engine tests remove their folders", async () => {
  await Promise.all(open.splice(0).map((e) => e.shutdown()));
  await stopAllJobs();
  await removeTrees(made.splice(0));
});

const lastEvents = (events: readonly EngineEvent[]): string => events.slice(-8).map((e) => (e.ev === "tool" ? `tool ${e.name} ${e.status}` : e.ev)).join(", ") || "no event at all";

export function rig(script: (req: ModelRequest, n: number, dir: string) => Step, opts: Partial<EngineOptions> = {}): Rig {
  const dir = mkdtempSync(join(tmpdir(), "navvied-engine-"));
  made.push(dir);
  const events: EngineEvent[] = [];
  const provider = new ScriptedProvider((req, n) => script(req, n, dir));
  const waiting = new Set<() => void>();
  const devices = new TestDevices();
  const engine = new Engine({ provider, cwd: dir, window: 100_000, emit: (e) => { events.push(e); for (const check of waiting) check(); }, heartbeatMs: 0, originBook: devices.book, ...opts });
  const when = (pred: () => boolean): Promise<void> => new Promise((resolve) => {
    const check = (): void => { if (!pred()) return; waiting.delete(check); resolve(); };
    waiting.add(check);
    check();
  });
  open.push(engine);
  const turn = async (cmd: Command, timeoutMs = 10_000) => {
    const from = events.length;
    engine.handle(cmd);
    await Promise.race([engine.idle(), new Promise((_, rej) => setTimeout(() => rej(new Error(`turn timed out\n${cmd.cmd} had got to: ${lastEvents(events.slice(from))}`)), timeoutMs))]);
    return events.slice(from);
  };
  const of = <K extends EngineEvent["ev"]>(ev: K, from = 0) => events.slice(from).filter((e): e is Extract<EngineEvent, { ev: K }> => e.ev === ev);
  return {
    engine, provider, events, dir, turn, of, when, devices,
    send: (cmd) => engine.handle(cmd),
    text: (from = 0) => of("text", from).map((e) => e.text).join(""),
    // The folder is removed now when it can be; when a program of the engine still holds it (Windows), `cleanupAll` removes it once that has exited.
    cleanup: () => { engine.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* removed later */ } },
  };
}

export const prompt = (text: string, extra: Partial<Extract<Command, { cmd: "prompt" }>> = {}): Command => ({ cmd: "prompt", text, ...extra });
export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const asTyped = (path: string): string => path.split("\\").join("/");
export const until = (pred: () => boolean, ms = 5000): Promise<void> => waitUntil(pred, ms);
