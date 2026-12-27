
import { CONTEXT_FRAME } from "../../engine/src/tools/untrusted.ts";
import type { Proven } from "../../engine/src/passed-checks.ts";
import { provenLinesIn } from "../../engine/src/prompt.ts";

export interface Hit {
  at: number;
  path: string;
  stream: boolean;
  requestBytes: number;
  systemChars: number;
  contextChars: number;
  tools: number;
  toolChars: number;
  messages: number;
  nudges: Proven[];
  inTokens: number;
  outTokens: number;
  estimated: boolean;
  status: number;
  ms: number;
  waitedMs: number;
}

export interface MeterLimits {
  perMinute?: number;
  maxTokens?: number;
  atOnce?: number;
  clock?: { now(): number; sleep(ms: number, signal?: AbortSignal): Promise<void> };
}

export interface Meter {
  port: number;
  url(run: string): string;
  take(run: string): Promise<Hit[]>;
  spent(): number;
  exhausted(): boolean;
  stop(): void;
}

const CONTEXT = new RegExp(`<${CONTEXT_FRAME}>[\\s\\S]*?</${CONTEXT_FRAME}>`, "g");
const contextIn = (texts: string[]): number => texts.reduce((n, t) => n + (t.match(CONTEXT) ?? []).join("").length, 0);

const text = (v: unknown): string => (typeof v === "string" ? v : Array.isArray(v) ? v.map((p) => (p && typeof p === "object" && "text" in p ? String((p as { text: unknown }).text) : "")).join("") : "");

function weigh(path: string, body: unknown): Pick<Hit, "systemChars" | "contextChars" | "tools" | "toolChars" | "messages" | "nudges"> {
  const b = (body && typeof body === "object" ? body : {}) as { messages?: { role?: string; content?: unknown }[]; system?: unknown; tools?: unknown[] };
  const tools = Array.isArray(b.tools) ? b.tools : [];
  const messages = Array.isArray(b.messages) ? b.messages : [];
  const system = path.endsWith("/messages") ? text(b.system) : messages.filter((m) => m.role === "system" || m.role === "developer").map((m) => text(m.content)).join("");
  return { systemChars: system.length, contextChars: contextIn(messages.map((m) => text(m.content))), tools: tools.length, toolChars: tools.length ? JSON.stringify(tools).length : 0, messages: messages.length, nudges: messages.flatMap((m) => provenLinesIn(text(m.content))) };
}

type Usage = { prompt_tokens?: number; completion_tokens?: number; input_tokens?: number; output_tokens?: number };
type Answer = { usage?: Usage; message?: { usage?: Usage }; response?: { usage?: Usage }; prompt_eval_count?: number; eval_count?: number };

function tokensOf(data: unknown, into: { in?: number; out?: number }): void {
  const d = (data ?? {}) as Answer;
  for (const u of [d.usage, d.message?.usage, d.response?.usage]) {
    if (!u) continue;
    const input = u.prompt_tokens ?? u.input_tokens, output = u.completion_tokens ?? u.output_tokens;
    if (typeof input === "number") into.in = input;
    if (typeof output === "number") into.out = output;
  }
  if (typeof d.prompt_eval_count === "number") into.in = d.prompt_eval_count;
  if (typeof d.eval_count === "number") into.out = d.eval_count;
}

const eventData = (line: string): string | undefined => (line.startsWith("data:") ? line.slice(5) : line.startsWith("{") ? line : undefined);

const sleep = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((done) => { const t = setTimeout(done, ms); signal?.addEventListener("abort", () => { clearTimeout(t); done(); }, { once: true }); });
const AGAIN = 8;
const LOOPBACK = "127.0.0.1";
const STREAMED = /event-stream|ndjson/;
const MODEL_PATHS = /\/(chat\/completions|messages|responses|api\/chat|api\/generate)$/;

export function startMeter(upstream: string, limits: MeterLimits = {}): Meter {
  const target = new URL(upstream);
  const basePath = target.pathname.replace(/\/+$/, "");
  const hits = new Map<string, Hit[]>();
  const open = new Map<string, number>();
  let free = Math.max(1, limits.atOnce ?? 1);
  const waiting: (() => void)[] = [];
  const leave = (): void => { const next = waiting.shift(); if (next) next(); else free += 1; };
  const enter = async (): Promise<() => void> => { if (free > 0) free -= 1; else await new Promise<void>((r) => { waiting.push(r); }); return leave; };
  const opened = (run: string, by: number): void => { open.set(run, (open.get(run) ?? 0) + by); };
  const now = limits.clock?.now ?? Date.now;
  const pause = limits.clock?.sleep ?? sleep;
  const gap = limits.perMinute ? 60_000 / limits.perMinute : 0;
  let last = 0, spent = 0, refused = false;
  const spaced = async (signal: AbortSignal): Promise<number> => { const wait = Math.max(0, last + gap - now()); if (wait) await pause(wait, signal); last = now(); return wait; };

  const server = Bun.serve({
    hostname: LOOPBACK,
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const m = /^\/run\/([^/]+)(\/.*)$/.exec(url.pathname);
      if (!m) return new Response("not a run of the counter", { status: 404 });
      const [, run, path] = m as unknown as [string, string, string];
      const started = now();
      opened(run, 1);
      const raw = req.method === "GET" || req.method === "HEAD" ? undefined : new Uint8Array(await req.arrayBuffer());
      let parsed: unknown;
      try { parsed = raw ? JSON.parse(new TextDecoder().decode(raw)) : undefined; } catch {}
      const counted = MODEL_PATHS.test(path) && parsed !== undefined;
      const release = counted ? await enter() : () => undefined;
      const headers = new Headers(req.headers);
      for (const h of ["host", "content-length", "accept-encoding"]) headers.delete(h);
      if (counted && limits.maxTokens !== undefined && spent + Math.ceil((raw?.length ?? 0) / 4) > limits.maxTokens) {
        refused = true;
        release(); opened(run, -1);
        return new Response("the token limit of this measurement is reached", { status: 402 });
      }
      let res: Response;
      let waitedMs = 0;
      try {
        for (let again = 0; ; again++) {
          if (counted && gap) waitedMs += await spaced(req.signal);
          res = await fetch(`${target.origin}${path}${url.search}`, { method: req.method, headers, ...(raw ? { body: raw } : {}), signal: req.signal });
          if (res.status !== 429 || !gap || again >= AGAIN || req.signal.aborted) break;
          await res.body?.cancel();
          const hint = Number(res.headers.get("retry-after"));
          const backoff = Number.isFinite(hint) && hint > 0 ? hint * 1000 : Math.min(60_000, 2_000 * 2 ** again);
          await pause(backoff, req.signal);
          waitedMs += backoff;
        }
      } catch (e) {
        release();
        const gaveUp = req.signal.aborted;
        record(run, { at: started, path, stream: false, requestBytes: raw?.length ?? 0, ...weigh(path, parsed), inTokens: Math.ceil((raw?.length ?? 0) / 4), outTokens: 0, estimated: true, status: gaveUp ? 499 : 502, ms: Date.now() - started, waitedMs });
        return new Response(`the counter could not reach the model: ${e instanceof Error ? e.message : String(e)}`, { status: gaveUp ? 499 : 502 });
      }
      const out = new Headers(res.headers);
      for (const h of ["content-encoding", "content-length", "transfer-encoding"]) out.delete(h);
      if (!counted || !res.body) { release(); opened(run, -1); return new Response(res.body, { status: res.status, headers: out }); }
      const stream = STREAMED.test(res.headers.get("content-type") ?? "");
      const [toClient, toCounter] = res.body.tee();
      void (async () => {
        const got: { in?: number; out?: number } = {};
        let answer = "";
        try {
          const reader = toCounter.getReader();
          const decoder = new TextDecoder();
          let pending = "";
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = decoder.decode(value, { stream: true });
            if (!stream) { answer += chunk; continue; }
            pending += chunk;
            for (let at = pending.indexOf("\n"); at >= 0; at = pending.indexOf("\n")) {
              const line = pending.slice(0, at).trim(); pending = pending.slice(at + 1);
              const data = eventData(line);
              if (data === undefined || line.includes("[DONE]")) continue;
              try { tokensOf(JSON.parse(data), got); } catch { continue; }
            }
          }
          if (!stream) { try { tokensOf(JSON.parse(answer), got); } catch {} }
        } catch {}
        const bytes = raw?.length ?? 0;
        record(run, { at: started, path, stream, requestBytes: bytes, ...weigh(path, parsed), inTokens: got.in ?? Math.ceil(bytes / 4), outTokens: got.out ?? 0, estimated: got.in === undefined || got.out === undefined, status: res.status, ms: Date.now() - started, waitedMs });
        release();
      })();
      return new Response(toClient, { status: res.status, headers: out });
    },
  });

  const record = (run: string, hit: Hit): void => { spent += hit.inTokens + hit.outTokens; const list = hits.get(run) ?? []; list.push(hit); hits.set(run, list); opened(run, -1); };

  return {
    port: server.port ?? 0,
    url: (run) => `http://${LOOPBACK}:${server.port}/run/${encodeURIComponent(run)}${basePath}`,
    take: async (run) => {
      for (let i = 0; i < 40 && (open.get(run) ?? 0) > 0; i++) await new Promise((r) => setTimeout(r, 50));
      const list = (hits.get(run) ?? []).sort((a, b) => a.at - b.at);
      hits.delete(run);
      open.delete(run);
      return list;
    },
    spent: () => spent,
    exhausted: () => refused,
    stop: () => server.stop(true),
  };
}
