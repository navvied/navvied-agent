import { waitAskedMs } from "@navvied/protocol";
import type { Account } from "./account.ts";

export interface AccountDevice { key: string; name: string }

export type ComputerEvent =
  | { t: "devices"; devices: AccountDevice[] }
  | ({ t: "added" } & AccountDevice)
  | { t: "removed"; key: string }
  | { t: "signed-out" }
  | { t: "memory" }
  | { t: "memory-keys" };

export type StreamEnd = "ended" | "signed-out" | "not-connected" | { retryAfterMs: number };
const TOO_MANY = 429;

const SILENCE_MS = 45_000;
const MOST_LINE_CHARS = 262_144;

const isDevice = (value: unknown): value is AccountDevice => {
  const d = value as AccountDevice;
  return typeof d === "object" && d !== null && typeof d.key === "string" && typeof d.name === "string";
};

export function computerEventOf(text: string): ComputerEvent | undefined {
  let value: { t?: unknown; devices?: unknown; key?: unknown; name?: unknown };
  try { value = JSON.parse(text) as typeof value; } catch { return undefined; }
  if (value?.t === "devices" && Array.isArray(value.devices)) return { t: "devices", devices: value.devices.filter(isDevice) };
  if (value?.t === "added" && isDevice(value)) return { t: "added", key: value.key, name: value.name };
  if (value?.t === "removed" && typeof value.key === "string") return { t: "removed", key: value.key };
  if (value?.t === "memory" || value?.t === "memory-keys") return { t: value.t };
  return value?.t === "signed-out" ? { t: "signed-out" } : undefined;
}

async function readLines(body: ReadableStream<Uint8Array>, line: (text: string) => void, heard: () => void): Promise<void> {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    heard();
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop()!;
    if (rest.length > MOST_LINE_CHARS) throw new Error("an event is too long");
    lines.forEach(line);
  }
}

export async function followComputer(send: typeof fetch, account: Account, stop: AbortSignal, tell: (event: ComputerEvent) => void, bytes: () => void = () => undefined, silenceMs = SILENCE_MS): Promise<StreamEnd> {
  const silent = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const heard = (): void => { clearTimeout(timer); timer = setTimeout(() => silent.abort(), silenceMs); timer.unref?.(); };
  let signedOut = false;
  try {
    heard();
    const res = await send(`${account.server.replace(/\/+$/, "")}/api/account/computers/events`, { headers: { authorization: `Bearer ${account.token}`, accept: "text/event-stream" }, signal: AbortSignal.any([stop, silent.signal]) });
    if (res.status === 401) return "signed-out";
    if (res.status === 404) return "not-connected";
    const asked = res.status === TOO_MANY ? waitAskedMs(res.headers.get("retry-after")) : 0;
    if (asked > 0) return { retryAfterMs: asked };
    if (!res.ok || !res.body) return "ended";
    await readLines(res.body, (text) => {
      const event = text.startsWith("data: ") && !stop.aborted ? computerEventOf(text.slice(6)) : undefined;
      if (!event) return;
      signedOut ||= event.t === "signed-out";
      tell(event);
    }, () => { heard(); bytes(); });
  } catch { return signedOut ? "signed-out" : "ended"; }
  finally { clearTimeout(timer); }
  return signedOut ? "signed-out" : "ended";
}
