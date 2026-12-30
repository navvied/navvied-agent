import { parseLenient } from "../lenient-json.ts";
import type { Message, ModelReply, ModelRequest, Part, Provider, StreamHandlers, TokenUsage, ToolCall } from "../types.ts";
import type { Credentials } from "../signin.ts";
import { EmptyAnswer, ProviderError } from "./provider-error.ts";
import { sseData } from "./sse.ts";
import { type AnswerRoom, answerRoom } from "./answer-room.ts";
import { cacheCounts } from "./cache-usage.ts";
import { fetchModel, hostOf, type ModelWait, limitOverMs, statusOfKind } from "./net.ts";


export interface MessagesApiConfig {
  wait?: ModelWait;
  readsPdf?: boolean;
  credentials?: Credentials;
  baseUrl: string;
  model: string;
  apiKey?: string;
  maxTokens?: number;
  window?: number;
  headers?: Record<string, string>;
}

const VERSION = "2023-06-01";
export const MESSAGES_HEADERS = { version: "anthropic-version", beta: "anthropic-beta", key: "x-api-key", defaultVersion: VERSION } as const;

type Block = Record<string, unknown>;
type Wire = { role: "user" | "assistant"; content: Block[] };

const part = (p: Part): Block => (p.type === "text" ? { type: "text", text: p.text } : p.type === "file" ? { type: "document", title: p.name, source: { type: "base64", media_type: p.mime, data: p.data } } : { type: "image", source: { type: "base64", media_type: p.mime, data: p.data } });
const blocks = (content: Message["content"]): Block[] => (content === undefined ? [] : typeof content === "string" ? (content ? [{ type: "text", text: content }] : []) : content.map(part));

export function toWire(messages: Message[]): Wire[] {
  const out: Wire[] = [];
  const add = (role: Wire["role"], content: Block[]): void => {
    if (!content.length) return;
    const last = out.at(-1);
    if (last && last.role === role) last.content.push(...content); else out.push({ role, content });
  };
  for (const m of messages) {
    if (m.role === "tool") add("user", [{ type: "tool_result", tool_use_id: m.toolCallId, content: typeof m.content === "string" && m.content ? m.content : "(no output)" }]);
    else if (m.role === "assistant") add("assistant", [...blocks(m.content), ...(m.toolCalls ?? []).map((c): Block => ({ type: "tool_use", id: c.id, name: c.name, input: parseLenient(c.arguments) ?? {} }))]);
    else add("user", blocks(m.content));
  }
  return out;
}

const BREAKPOINT = { type: "ephemeral" } as const;
const markLast = (list: Block[]): Block[] => list.map((b, i) => (i === list.length - 1 ? { ...b, cache_control: BREAKPOINT } : b));

function withBreakpoints(wire: Wire[]): Wire[] {
  const last = wire.length - 1;
  const before = wire.findLastIndex((m, i) => i < last && m.role === "user");
  return wire.map((m, i) => (i === last || i === before ? { ...m, content: markLast(m.content) } : m));
}

export class MessagesApiProvider implements Provider {
  constructor(private readonly cfg: MessagesApiConfig) {}
  get readsPdf(): boolean { return this.cfg.readsPdf === true; }

  private url(): string { return `${this.cfg.baseUrl.replace(/\/+$/, "")}/messages`; }
  private async headers(): Promise<Record<string, string>> {
    const login = this.cfg.credentials ? await this.cfg.credentials.headers(new Headers(this.cfg.headers)) : {};
    return { "content-type": "application/json", [MESSAGES_HEADERS.version]: VERSION, ...(this.cfg.apiKey ? { [MESSAGES_HEADERS.key]: this.cfg.apiKey } : {}), ...this.cfg.headers, ...login };
  }
  private shaped(body: Record<string, unknown>): string { return JSON.stringify(this.cfg.credentials ? this.cfg.credentials.body(body) : body); }

  private async ask(body: Record<string, unknown>, signal: AbortSignal): Promise<Response> {
    const send = async (max_tokens: number): Promise<Response> => fetchModel(this.url(), { method: "POST", headers: await this.headers(), body: this.shaped({ ...body, max_tokens }), signal }, this.cfg.wait);
    if (this.cfg.maxTokens) return send(this.cfg.maxTokens);
    let room: AnswerRoom | undefined = answerRoom(`${this.url()} ${this.cfg.model}`, body, this.cfg.window);
    for (;;) {
      const res = await send(room.tokens);
      if (res.ok) return res;
      const said = await res.text().catch(() => "");
      room = room.again(res.status, said);
      if (!room) return new Response(said, { status: res.status, statusText: res.statusText, headers: res.headers });
    }
  }

  private async fail(res: Response): Promise<never> {
    const text = await res.text().catch(() => "");
    let detail = text.slice(0, 400);
    try { detail = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? detail; } catch {}
    throw new ProviderError(`the model endpoint answered ${res.status}${detail ? `: ${detail}` : ""}`, res.status, limitOverMs(res, text));
  }

  async stream(req: ModelRequest, signal: AbortSignal, on: StreamHandlers): Promise<ModelReply> {
    const body: Record<string, unknown> = { model: this.cfg.model, stream: true, messages: withBreakpoints(toWire(req.messages)) };
    if (req.system) body.system = markLast([{ type: "text", text: req.system }]);
    if (req.tools.length) body.tools = markLast(req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })));
    if (req.effort) body.output_config = { effort: req.effort === "minimal" ? "low" : req.effort };

    return this.answerTo(body, signal, on);
  }

  private async answerTo(body: Record<string, unknown>, signal: AbortSignal, on: StreamHandlers): Promise<ModelReply> {
    on.calling?.({ model: this.cfg.model, host: hostOf(this.url()) });
    const res = await this.ask(body, signal);
    if (!res.ok || !res.body) return this.fail(res);

    const reply: ModelReply = { content: "", calls: [], finish: "" };
    const calls = new Map<number, ToolCall>();
    let prompt = 0, completion = 0;
    let cached: Pick<TokenUsage, "cacheRead" | "cacheWrite"> = {};
    for await (const data of sseData(res.body)) {
      let event: any;
      try { event = JSON.parse(data); } catch { continue; }
      switch (event.type) {
        case "message_start": {
          const u = event.message?.usage ?? {};
          cached = cacheCounts(u.cache_read_input_tokens, u.cache_creation_input_tokens);
          prompt = (u.input_tokens ?? 0) + (cached.cacheRead ?? 0) + (cached.cacheWrite ?? 0);
          completion = u.output_tokens ?? 0;
          break;
        }
        case "content_block_start": {
          const block = event.content_block ?? {};
          if (block.type === "tool_use") {
            calls.set(event.index, { id: block.id, name: block.name, arguments: "" });
            on.toolStarted(block.id, block.name);
          }
          break;
        }
        case "content_block_delta": {
          const d = event.delta ?? {};
          if (d.type === "text_delta" && d.text) { reply.content += d.text; on.text(d.text); }
          else if (d.type === "thinking_delta" && d.thinking) on.thought(d.thinking);
          else if (d.type === "input_json_delta") { const call = calls.get(event.index); if (call && d.partial_json) { call.arguments += d.partial_json; on.toolWriting?.(d.partial_json); } }
          break;
        }
        case "content_block_stop": { const call = calls.get(event.index); if (call) on.toolWritten?.(call); break; }
        case "message_delta":
          if (event.delta?.stop_reason) reply.finish = event.delta.stop_reason;
          if (event.usage?.output_tokens !== undefined) completion = event.usage.output_tokens;
          break;
        case "error":
          throw new ProviderError(`the model endpoint reported an error: ${event.error?.message ?? "unknown"}`, statusOfKind(event.error?.type));
        default: break;
      }
    }
    reply.calls = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c);
    reply.usage = { prompt, completion, ...cached };
    return reply;
  }

  async complete(system: string, user: string, signal: AbortSignal): Promise<string> {
    const said = await this.answerTo({ model: this.cfg.model, stream: true, system, messages: [{ role: "user", content: user }] }, signal, { text() {}, thought() {}, toolStarted() {} });
    if (!said.content.trim()) throw new EmptyAnswer();
    return said.content;
  }
}
