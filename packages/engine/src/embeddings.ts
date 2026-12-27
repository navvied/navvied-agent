import { hideSecrets } from "./redact.ts";

export interface EmbeddingConfig {
  baseUrl: string;
  model: string;
  api: "chat" | "ollama";
  apiKey?: string;
}

export const EMBED_TEXT_MAX = 1_500;
export const EMBED_BATCH = 32;
const TIMEOUT_MS = 8_000;

export class EmbeddingError extends Error {}

export function forEmbedding(text: string): string {
  return hideSecrets(text).replace(/\s+/g, " ").trim().slice(0, EMBED_TEXT_MAX);
}

function unit(v: readonly number[]): Float32Array {
  const out = Float32Array.from(v);
  let sum = 0;
  for (const x of out) sum += x * x;
  const length = Math.sqrt(sum) || 1;
  for (let i = 0; i < out.length; i++) out[i]! /= length;
  return out;
}

export const dot = (a: Float32Array, b: Float32Array): number => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!; return s; };

const endpoint = (c: EmbeddingConfig): string => `${c.baseUrl.replace(/\/+$/, "")}${c.api === "ollama" ? "/api/embed" : "/embeddings"}`;

async function call(config: EmbeddingConfig, texts: readonly string[], signal: AbortSignal | undefined, fetcher: typeof fetch): Promise<Float32Array[]> {
  let res: Response;
  try {
    res = await fetcher(endpoint(config), {
      method: "POST",
      headers: { "content-type": "application/json", ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}) },
      body: JSON.stringify({ model: config.model, input: texts }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new EmbeddingError((e as Error).name === "TimeoutError" || (e as Error).name === "AbortError" ? "the embeddings server did not answer in time" : "the embeddings server could not be reached");
  }
  if (!res.ok) throw new EmbeddingError(res.status === 401 || res.status === 403 ? "the embeddings server did not accept the key" : `the embeddings server answered with status ${res.status}`);
  let body: unknown;
  try { body = await res.json(); } catch { throw new EmbeddingError("the embeddings server answered in a form that is not understood"); }
  const rows = config.api === "ollama"
    ? (body as { embeddings?: unknown }).embeddings
    : ((body as { data?: { index?: number; embedding?: unknown }[] }).data ?? []).slice().sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((d) => d.embedding);
  const ok = Array.isArray(rows) && rows.length === texts.length && rows.every((r) => Array.isArray(r) && r.length > 0 && r.every((x) => typeof x === "number" && Number.isFinite(x)));
  if (!ok) throw new EmbeddingError("the embeddings server answered in a form that is not understood");
  const vectors = (rows as number[][]).map(unit);
  if (vectors.some((v) => v.length !== vectors[0]!.length)) throw new EmbeddingError("the embeddings server answered with vectors of different sizes");
  return vectors;
}

export async function embed(config: EmbeddingConfig, texts: readonly string[], signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<Float32Array[]> {
  const safe = texts.map(forEmbedding);
  const out: Float32Array[] = [];
  for (let at = 0; at < safe.length; at += EMBED_BATCH) out.push(...(await call(config, safe.slice(at, at + EMBED_BATCH), signal, fetcher)));
  return out;
}

const FUSED_PLACE_DAMPING = 60;

export function fuse<K>(lists: readonly (readonly K[])[]): Map<K, number> {
  const score = new Map<K, number>();
  for (const list of lists) list.forEach((key, place) => score.set(key, (score.get(key) ?? 0) + 1 / (FUSED_PLACE_DAMPING + place)));
  return score;
}
