import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Env } from "../src/config.ts";
import type { System } from "../src/system.ts";
import type { IO } from "../src/io.ts";
import { startEngine } from "../src/commands/engine.ts";
import { readEngineRecord } from "../src/engine-registry.ts";
import { engineAnswers } from "../src/reach-engine.ts";
import { removeNow } from "../../protocol/test/support/cleanup.ts";
import { waitUntil } from "../../protocol/test/support/test-end.ts";
import { CONTEXT_FRAME } from "../../engine/src/tools/untrusted.ts";
import { CUT_NOTE } from "../../engine/src/connection-cut.ts";

const PROGRAM_NOTE = new RegExp(`\\s*<${CONTEXT_FRAME}>[\\s\\S]*?</${CONTEXT_FRAME}>`, "g");
export const withoutProgramNotes = <M extends { role: string; content?: unknown }>(messages: M[]): M[] => messages.flatMap((m) => {
  if (m.role !== "user" || typeof m.content !== "string") return [m];
  const said = m.content.split(PROGRAM_NOTE).map((part) => part.trim()).filter(Boolean).at(-1);
  return said ? [{ ...m, content: said }] : [];
});

const engines: (() => Promise<void>)[] = [];
export const stopEngines = async (): Promise<void> => { await Promise.all(engines.splice(0).map((stop) => stop())); };
async function engineInThisProgram(io: IO, log: IO["stderr"]): Promise<{ port: number; token: string }> {
  const running = readEngineRecord(io.env);
  if (running && await engineAnswers(running)) return running;
  const started = await startEngine({ json: false, yes: false, thinking: false }, { ...io, interactive: false, stderr: log });
  if (!started.ok) throw new Error(started.error);
  let ending: Promise<void> | undefined;
  const stop = (): Promise<void> => (ending ??= started.stop());
  void started.asked.then(stop);
  engines.push(stop);
  return readEngineRecord(io.env)!;
}

export class InputQueue implements AsyncIterable<string> {
  #buffer: string[] = [];
  #waiting: ((r: IteratorResult<string>) => void) | undefined;
  #ended = false;
  push(chunk: string): void {
    if (this.#waiting) { const w = this.#waiting; this.#waiting = undefined; w({ value: chunk, done: false }); } else this.#buffer.push(chunk);
  }
  end(): void { this.#ended = true; if (this.#waiting) { const w = this.#waiting; this.#waiting = undefined; w({ value: undefined, done: true }); } }
  [Symbol.asyncIterator](): AsyncIterator<string> {
    return {
      next: () => {
        const v = this.#buffer.shift();
        if (v !== undefined) return Promise.resolve({ value: v, done: false });
        if (this.#ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => { this.#waiting = resolve; });
      },
    };
  }
}

export interface FakeSystem extends System {
  opened: string[];
  copied: string[];
  installed: Record<string, string>;
  runs: Record<string, (argv: string[], on: (line: string) => void, input: { onLine(listener: (line: string) => void): void }) => { code: number; output: string } | Promise<{ code: number; output: string }>>;
  ran: string[][];
}

export function fakeSystem(over: Partial<Pick<FakeSystem, "installed" | "runs">> = {}): FakeSystem {
  const sys: FakeSystem = {
    opened: [], copied: [], installed: over.installed ?? {}, runs: over.runs ?? {}, ran: [],
    open: (url) => { sys.opened.push(url); },
    copy: async (text) => { sys.copied.push(text); return true; },
    which: (command) => sys.installed[command],
    run: async (argv, options = {}) => {
      sys.ran.push(argv);
      const key = Object.keys(sys.runs).sort((a, b) => b.length - a.length).find((k) => argv.join(" ").startsWith(k));
      if (!key) return { code: 127, output: "" };
      let listener: ((line: string) => void) | undefined;
      options.input?.((line) => listener?.(line));
      return sys.runs[key]!(argv, (line) => options.onLine?.(line), { onLine: (l) => { listener = l; } });
    },
  };
  return sys;
}

export function fakeIO(opts: { interactive?: boolean; color?: boolean; env?: Env; stdin?: string; fetch?: typeof fetch; system?: System; dock?: IO["dock"] } = {}) {
  const out: string[] = [], err: string[] = [], engineLog: string[] = [];
  const input = new InputQueue();
  if (opts.stdin !== undefined) { input.push(opts.stdin); input.end(); }
  const handlers = new Set<() => void>();
  (opts.env ??= {}).NAVVIED_GUEST_MODELS ??= "0";
  const io: IO = {
    stdout: { write: (s) => { out.push(s); } },
    stderr: { write: (s) => { err.push(s); } },
    stdin: input,
    interactive: opts.interactive ?? false,
    color: opts.color ?? false,
    env: (opts.env ??= {}),
    system: opts.system ?? fakeSystem(),
    fetch: opts.fetch ?? globalThis.fetch,
    onInterrupt: (h) => { handlers.add(h); return () => { handlers.delete(h); }; },
    lines: () => (async function* () {
      let buffer = "";
      for await (const chunk of input) {
        buffer += chunk;
        let i: number;
        while ((i = buffer.indexOf("\n")) >= 0) { yield buffer.slice(0, i).replace(/\r$/, ""); buffer = buffer.slice(i + 1); }
      }
      if (buffer) yield buffer;
    })(),
    prompt: (text) => { if (opts.interactive) err.push(text); },
    ...(opts.dock ? { dock: opts.dock } : {}),
    reach() { return engineInThisProgram(this, { write: (s) => { engineLog.push(s); } }); },
  };
  return { io, input, out: () => out.join(""), err: () => err.join(""), engineLog: () => engineLog.join(""), listening: () => handlers.size > 0, interrupt: () => { for (const h of [...handlers]) h(); } };
}

export const tempDir = (): string => mkdtempSync(join(tmpdir(), "navvied-cli-"));
export const remove = (d: string): void => removeNow(d);

export const LONG_ANSWER = Array.from({ length: 2000 }, (_, i) => `word${i}`).join(" ");
export const CUT_SAID = "The cause is the init ";
export const CUT_REST = "binary of the wrong version.";

export const isStray = (req: Request): boolean => req.method !== "POST";
export const refuseStray = (): Response => new Response(null, { status: 404 });

export function startMockModel() {
  const requests: any[] = [];
  const enc = new TextEncoder();
  let open = 0;
  let finished = 0;
  let gate: Promise<void> = new Promise(() => {}), letGo = (): void => {};
  const closeGate = (): void => { gate = new Promise((r) => { letGo = r; }); };
  closeGate();
  const sse = (chunks: unknown[], delay = 0, held = false, cut = false) => {
    let gone: () => void = () => {};
    const away = new Promise<void>((r) => { gone = r; });
    return new Response(new ReadableStream({
      async start(c) {
        open++;
        try {
          for (const x of chunks) {
            c.enqueue(enc.encode(`data: ${JSON.stringify(x)}\n\n`));
            if (held) { held = false; await Promise.race([gate, away]); }
            else if (delay) await Bun.sleep(delay);
          }
          if (cut) { c.error(undefined); return; }
          c.enqueue(enc.encode("data: [DONE]\n\n"));
          c.close();
          finished++;
        } catch {} finally { open--; }
      },
      cancel() { gone(); },
    }), { headers: { "content-type": "text/event-stream" } });
  };
  const usage = (n: number) => ({ choices: [], usage: { prompt_tokens: n, completion_tokens: 10 } });
  const text = (t: string, n = 100, delay = 0, held = false) => sse([...t.split(" ").map((w, i) => ({ choices: [{ delta: { content: (i ? " " : "") + w } }] })), { choices: [{ delta: {}, finish_reason: "stop" }] }, usage(n)], delay, held);
  let calls = 0;
  const call = (name: string, args: unknown) => {
    const a = JSON.stringify(args);
    return sse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${++calls}`, type: "function", function: { name, arguments: a.slice(0, 8) } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: a.slice(8) } }] } }] },
      { choices: [{ delta: {}, finish_reason: "tool_calls" }] }, usage(120),
    ]);
  };

  const server = Bun.serve({
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      if (isStray(req)) return refuseStray();
      const body: any = await req.json();
      requests.push({ auth: req.headers.get("authorization"), body });
      const messages: any[] = withoutProgramNotes(body.messages);
      const system = String(messages[0]?.content ?? "");
      const last = messages.at(-1);
      const user = String([...messages].reverse().find((m) => m.role === "user")?.content ?? "");
      if (!body.stream) return Response.json({ choices: [{ message: { content: "SUMMARY" } }] });
      if (/\bfail\b/.test(user)) return new Response("model is down", { status: 500 });
      if (/\brefuse the key\b/.test(user) && !/\bmessage agent\b/.test(user)) return new Response("the key was refused", { status: 401 });
      const write = /\bwrite (\S+)/.exec(user);
      const justRead = last?.role === "tool" && messages.at(-2)?.tool_calls?.[0]?.function?.name === "Read";
      if (write && justRead) return call("Write", { file_path: write[1], content: "hello from the agent\n" });
      if (last?.role === "tool") return text(`done: ${String(last.content).replace(/\s+/g, " ").slice(0, 60)}`);
      if (system.includes("PLAN MODE") && /\bplan\b/.test(user)) return call("ExitPlanMode", { plan: "1. First step\n2. Second step" });
      if (write) return existsSync(write[1]!) ? call("Read", { file_path: write[1] }) : call("Write", { file_path: write[1], content: "hello from the agent\n" });
      const spoken = /\bsay the password (\S+)/.exec(user);
      if (spoken) return call("Bash", { command: `echo my password is ${spoken[1]}` });
      const runIt = /^run the command: (.+)$/m.exec(user);
      if (runIt) return call("Bash", { command: runIt[1] });
      const readIt = /\bread the file (\S+)/.exec(user);
      if (readIt) return call("Read", { file_path: readIt[1] });
      if (/\bbash\b/.test(user)) return call("Bash", { command: /\bmark\b/.test(user) ? "echo mark=$ONLY_IN_THIS_TERMINAL key=$ONLY_IN_THIS_TERMINAL_API_KEY." : "echo from-shell" });
      const fetchUrl = /\bfetch (\S+)/.exec(user);
      if (fetchUrl) return call("WebFetch", { url: fetchUrl[1] });
      const remembering = /\bremember for this project: (.+)/.exec(user);
      if (remembering) return call("Remember", { action: "add", scope: "project", note: remembering[1] });
      if (/\blist the agents\b/.test(user)) return call("Agents", { action: "list" });
      const taking = /\btake task (\d+)/.exec(user);
      if (taking) return call("Agents", { action: "take", task: Number(taking[1]) });
      const assigned = /\bassign agent (.+?) to (.+)/.exec(user);
      if (assigned) return call("Agents", { action: "assign", to: assigned[1], text: assigned[2] });
      const spawned = /\bspawn agent (\S+)(?: on (\S+) at (\S+))? to (.+)/.exec(user);
      if (spawned) return call("Agents", { action: "spawn", to: spawned[1], text: spawned[4], ...(spawned[2] ? { model: spawned[2], effort: spawned[3] } : {}) });
      const toAgent = /\bmessage agent (\S+) (.+)/.exec(user.replace(/^<agent-message[^>]*>/, ""));
      if (toAgent) return call("Agents", { action: "message", to: toAgent[1], text: toAgent[2] });
      if (/\bwhere are you working\b/.test(user)) return call("Bash", { command: "pwd" });
      if (user.includes(CUT_NOTE)) return text(CUT_REST);
      if (/\bcut short\b/.test(user)) return sse([{ choices: [{ delta: { content: CUT_SAID } }] }], 0, true, true);
      if (/\bheld\b/.test(user)) return text("answer that waits to be let go", 100, 0, true);
      if (/\bslow\b/.test(user)) return text("thinking for a long while before answering", 100, 400);
      if (/\ba long answer\b/.test(user)) return text(LONG_ANSWER);
      return text("all done here");
    },
  });
  return { url: `http://127.0.0.1:${server.port}/v1`, requests, streaming: () => open, finished: () => finished, release: () => { letGo(); closeGate(); }, stop: () => server.stop(true) };
}

export async function endHub(hub: { cancel(): void; stop(): Promise<void> }): Promise<void> { hub.cancel(); await hub.stop(); }

export const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
export const until = (pred: () => boolean, ms = 20_000): Promise<void> => waitUntil(pred, ms);

export async function savingInTheFolderOf(file: string): Promise<{ done(): Promise<void> }> {
  const folder = tempDir();
  const script = join(folder, "holder.ts");
  writeFileSync(script, `import { withFileLock } from ${JSON.stringify(join(import.meta.dir, "..", "..", "engine", "src", "file-lock.ts"))};\nimport { readSync, writeSync } from "node:fs";\nwithFileLock(${JSON.stringify(file)}, () => { writeSync(1, "held"); readSync(0, new Uint8Array(1)); });\n`);
  const holder = Bun.spawn([process.execPath, script], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  await holder.stdout.getReader().read();
  return { done: async () => { holder.kill("SIGKILL"); await holder.exited; remove(folder); } };
}
