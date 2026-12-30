import type { ModelFault } from "@navvied/protocol";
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

  override get fault(): ModelFault { return "silent"; }

  words(model: string): string {
    return `${model} ${this.started ? "stopped answering" : "did not answer"}. Try again or pick another model.`;
  }
}

export const hostOf = (url: string): string => { try { return new URL(url).host; } catch { return url; } };
const originOf = (url: string): string => { try { return new URL(url).origin; } catch { return url; } };

type NetFault = Extract<ModelFault, "refused" | "unknown address" | "dropped" | "tls">;

class ModelUnreachable extends ProviderError {
  constructor(message: string, private readonly kind: Extract<NetFault, "refused" | "unknown address">) {
    super(message);
    this.name = "ModelUnreachable";
  }

  override get fault(): ModelFault { return this.kind; }
}

const NET_FAULTS: ReadonlyMap<string, NetFault> = new Map([
  ["ECONNREFUSED", "refused"],
  ["ENOTFOUND", "unknown address"],
  ...["ECONNRESET", "ECONNABORTED", "EPIPE", "ETIMEDOUT", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN", "UND_ERR_SOCKET", "UND_ERR_CLOSED", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"].map((code): [string, NetFault] => [code, "dropped"]),
]);

const TLS_CODE = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|HOSTNAME_MISMATCH|ERR_TLS|ERR_SSL/;

const faultOfCode = (e: unknown): NetFault | undefined => {
  const code = e instanceof Error ? (e as { code?: unknown }).code : undefined;
  if (typeof code !== "string") return undefined;
  return NET_FAULTS.get(code) ?? (TLS_CODE.test(code) ? "tls" : undefined);
};

export const netFault = (e: unknown): NetFault | undefined => (e instanceof ProviderError ? undefined : faultOfCode(e) ?? (e instanceof Error ? faultOfCode(e.cause) : undefined));

export const connectionDropped = (e: unknown): boolean => netFault(e) === "dropped";

function unreachable(e: unknown, url: string): ProviderError | undefined {
  const fault = netFault(e);
  if (fault === "refused") return new ModelUnreachable(`Nothing answers at ${originOf(url)}. Start the model server, then send again.`, fault);
  if (fault === "unknown address") return new ModelUnreachable(`The address ${originOf(url)} was not found. Check it in the settings, then send again.`, fault);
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

const RESET_HEADER = /ratelimit(?:-unified)?-reset$/i;
const LATEST_IN_SECONDS = 1e11;
const LONGEST_SPAN_IN_SECONDS = 1e8;
const RESETS_IN_BODY = /"(?:resets?_in_seconds|retry_after(?:_seconds)?)"\s*:\s*"?(\d+(?:\.\d+)?)/i;
const RESETS_AT_BODY = /"resets?_at"\s*:\s*"?([^",}\s]+)/i;
const DELAY_IN_BODY = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i;

const moment = (said: string | undefined, now: number): number | undefined => {
  if (!said) return undefined;
  const number = Number(said), at = !Number.isFinite(number) ? Date.parse(said) : number > LATEST_IN_SECONDS ? number : number * 1000 + (number < LONGEST_SPAN_IN_SECONDS ? now : 0);
  return Number.isNaN(at) ? undefined : at;
};

export function limitOverMs(res: Response, body: string, now: number = Date.now()): number | undefined {
  const waits = retryAfterMs(res, now);
  if (waits !== undefined) return waits;
  const seconds = RESETS_IN_BODY.exec(body)?.[1] ?? DELAY_IN_BODY.exec(body)?.[1];
  if (seconds) return Math.round(Number(seconds) * 1000);
  const at = moment(RESETS_AT_BODY.exec(body)?.[1], now) ?? [...res.headers].flatMap(([name, said]) => (RESET_HEADER.test(name) ? moment(said, now) ?? [] : []))[0];
  return at !== undefined && at > now ? at - now : undefined;
}

export function statusOfKind(kind: string | undefined): number | undefined {
  if (!kind) return undefined;
  if (/overload/i.test(kind)) return 529;
  if (/rate.?limit/i.test(kind)) return 429;
  if (/server_error|api_error|internal/i.test(kind)) return 500;
  return undefined;
}
