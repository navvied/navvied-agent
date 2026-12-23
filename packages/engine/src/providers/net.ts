import { ProviderError } from "./provider-error.ts";

export const FIRST_ANSWER_MS = 180_000;
export const QUIET_GAP_MS = 300_000;

export interface ModelWait { firstMs: number; gapMs: number }
export const MODEL_WAIT: ModelWait = { firstMs: FIRST_ANSWER_MS, gapMs: QUIET_GAP_MS };

const NO_BODY_STATUS = new Set([101, 204, 205, 304]);

export class ModelSilent extends ProviderError {
  constructor(readonly host: string, readonly started: boolean) {
    super(started ? `the model at ${host} stopped answering` : `the model at ${host} did not answer`);
    this.name = "ModelSilent";
  }

  words(model: string): string {
    return `${model} ${this.started ? "stopped answering" : "did not answer"}. Try again or pick another model.`;
  }
}

export const hostOf = (url: string): string => { try { return new URL(url).host; } catch { return url; } };
const originOf = (url: string): string => { try { return new URL(url).origin; } catch { return url; } };

function unreachable(e: unknown, url: string): ProviderError | undefined {
  const code = (e as { code?: string }).code ?? (e as { cause?: { code?: string } }).cause?.code;
  if (code === "ECONNREFUSED") return new ProviderError(`Nothing answers at ${originOf(url)}. Start the model server, then send again.`);
  if (code === "ENOTFOUND") return new ProviderError(`The address ${originOf(url)} was not found. Check it in the settings, then send again.`);
  return undefined;
}

export async function fetchModel(url: string, init: RequestInit & { signal: AbortSignal }, wait: ModelWait = MODEL_WAIT): Promise<Response> {
  const ours = new AbortController();
  const host = hostOf(url);
  let started = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watch = (ms: number): void => { clearTimeout(timer); timer = setTimeout(() => ours.abort(new ModelSilent(host, started)), ms); };
  const why = (e: unknown): unknown => (ours.signal.aborted && !init.signal.aborted ? ours.signal.reason : e);
  watch(wait.firstMs);
  let res: Response;
  try { res = await fetch(url, { ...init, signal: AbortSignal.any([init.signal, ours.signal]) }); }
  catch (e) { clearTimeout(timer); throw unreachable(e, url) ?? why(e); }
  if (!res.body || NO_BODY_STATUS.has(res.status)) { clearTimeout(timer); return res; }
  const reader = res.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (started) watch(wait.gapMs);
      try {
        const chunk = await reader.read();
        clearTimeout(timer);
        if (chunk.done) { controller.close(); return; }
        started = true;
        controller.enqueue(chunk.value);
      } catch (e) { clearTimeout(timer); controller.error(why(e)); }
    },
    cancel(reason) { clearTimeout(timer); return reader.cancel(reason); },
  });
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

export function retryAfterMs(res: Response, now: number = Date.now()): number | undefined {
  const raw = res.headers.get("retry-after")?.trim();
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

export function statusOfKind(kind: string | undefined): number | undefined {
  if (!kind) return undefined;
  if (/overload/i.test(kind)) return 529;
  if (/rate.?limit/i.test(kind)) return 429;
  if (/server_error|api_error|internal/i.test(kind)) return 500;
  return undefined;
}
