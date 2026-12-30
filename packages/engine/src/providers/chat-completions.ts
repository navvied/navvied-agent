import type { Message, ModelReply, ModelRequest, Part, Provider, StreamHandlers, ToolCall } from "../types.ts";
import { sseData } from "./sse.ts";
import { cacheCounts } from "./cache-usage.ts";
import { strictArguments } from "../lenient-json.ts";
import { EmptyAnswer, ProviderError } from "./provider-error.ts";
import { fetchModel, hostOf, type ModelWait, limitOverMs, retryAfterMs } from "./net.ts";
import type { Credentials } from "../signin.ts";

export interface ChatCompletionsConfig {
  wait?: ModelWait;
  baseUrl: string;
  model: string;
  apiKey?: string;
  reasoning?: "effort" | "none";
  effortField?: "reasoning_effort" | "reasoning";
  headers?: Record<string, string>;
}

const part = (p: Part) => (p.type === "text" ? { type: "text", text: p.text } : { type: "image_url", image_url: { url: `data:${p.mime};base64,${p.data}` } });
const sendable = (p: Part): boolean => p.type !== "file";

export function toWire(m: Message): Record<string, unknown> {
  if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: typeof m.content === "string" ? m.content : "" };
  const content = m.content === undefined ? null : typeof m.content === "string" ? m.content : m.content.filter(sendable).map(part);
  const out: Record<string, unknown> = { role: m.role, content };
  if (m.toolCalls?.length) out.tool_calls = m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: strictArguments(c.arguments) } }));
  return out;
}

type WireContent = string | Record<string, unknown>[] | null;
const asParts = (c: WireContent): Record<string, unknown>[] => (c === null ? [] : typeof c === "string" ? (c ? [{ type: "text", text: c }] : []) : c);
const joined = (a: WireContent, b: WireContent): WireContent => (typeof a === "string" && typeof b === "string" ? [a, b].filter(Boolean).join("\n\n") : [...asParts(a), ...asParts(b)]);

function alternating(wire: Record<string, unknown>[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const m of wire) {
    const last = out.at(-1);
    if (last?.role === "user" && m.role === "user") out[out.length - 1] = { ...last, content: joined(last.content as WireContent, m.content as WireContent) };
    else out.push(m);
  }
  return out;
}

export class ChatCompletionsProvider implements Provider {
  constructor(private readonly cfg: ChatCompletionsConfig, private readonly credentials?: Credentials) {}

  private url(): string { return `${this.cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`; }
  private async headers(): Promise<Record<string, string>> {
    const login = this.credentials ? await this.credentials.headers(new Headers(this.cfg.headers)) : {};
    return { "content-type": "application/json", ...(this.cfg.apiKey ? { authorization: `Bearer ${this.cfg.apiKey}` } : {}), ...this.cfg.headers, ...login };
  }

  async stream(req: ModelRequest, signal: AbortSignal, on: StreamHandlers): Promise<ModelReply> {
    const body: Record<string, unknown> = {
      model: this.cfg.model, stream: true, stream_options: { include_usage: true },
      messages: [{ role: "system", content: req.system }, ...alternating(req.messages.map(toWire))],
    };
    if (req.tools.length) body.tools = req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
    if (req.effort && this.cfg.reasoning !== "none") { if (this.cfg.effortField === "reasoning") body.reasoning = { effort: req.effort }; else body.reasoning_effort = req.effort; }

    on.calling?.({ model: this.cfg.model, host: hostOf(this.url()) });
    const res = await fetchModel(this.url(), { method: "POST", headers: await this.headers(), body: JSON.stringify(body), signal }, this.cfg.wait);
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => ""), detail = text.slice(0, 400);
      throw new ProviderError(`the model endpoint answered ${res.status}${detail ? `: ${detail}` : ""}`, res.status, limitOverMs(res, text));
    }

    const reply: ModelReply = { content: "", calls: [], finish: "" };
    const calls = new Map<number, ToolCall>();
    const announced = new Set<number>();
    let writing = 0;
    for await (const data of sseData(res.body)) {
      let json: any;
      try { json = JSON.parse(data); } catch { continue; }
      if (json.usage) reply.usage = { prompt: json.usage.prompt_tokens ?? 0, completion: json.usage.completion_tokens ?? 0, ...cacheCounts(json.usage.prompt_tokens_details?.cached_tokens ?? json.usage.prompt_cache_hit_tokens) };
      const choice = json.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta ?? {};
      const thought = delta.reasoning_content ?? delta.reasoning;
      if (typeof thought === "string" && thought) on.thought(thought);
      if (typeof delta.content === "string" && delta.content) { reply.content += delta.content; on.text(delta.content); }
      for (const tc of delta.tool_calls ?? []) {
        const index: number = tc.index ?? 0;
        if (index !== writing) { const written = calls.get(writing); if (written) on.toolWritten?.(written); writing = index; }
        const call = calls.get(index) ?? { id: tc.id || `call_${calls.size + 1}_${Math.random().toString(36).slice(2, 8)}`, name: "", arguments: "" };
        if (tc.id) call.id = tc.id;
        if (tc.function?.name) call.name += tc.function.name;
        if (tc.function?.arguments) { call.arguments += tc.function.arguments; on.toolWriting?.(tc.function.arguments); }
        calls.set(index, call);
        if (call.name && !announced.has(index)) { announced.add(index); on.toolStarted(call.id, call.name); }
      }
      if (choice.finish_reason) reply.finish = choice.finish_reason;
    }
    reply.calls = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c);
    return reply;
  }

  async complete(system: string, user: string, signal: AbortSignal): Promise<string> {
    const res = await fetchModel(this.url(), {
      method: "POST", headers: await this.headers(), signal,
      body: JSON.stringify({ model: this.cfg.model, stream: false, messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
    }, this.cfg.wait);
    if (!res.ok) throw new ProviderError(`the model endpoint answered ${res.status}`, res.status, retryAfterMs(res));
    const json: any = await res.json();
    const text = json?.choices?.[0]?.message?.content;
    if (typeof text !== "string" || !text.trim()) throw new EmptyAnswer();
    return text;
  }
}
