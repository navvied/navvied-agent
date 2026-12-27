import { computerIdOf } from "@navvied/protocol";
import type { Account } from "../src/account.ts";
import type { AccountDevice, ComputerEvent } from "../src/computer-events.ts";

export const ACCOUNT: Account = { server: "https://account.example", token: "nv_test", email: "you@example.com" };

export function fakeAccount(devices: AccountDevice[] = []) {
  const calls: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();
  const known = new Map(devices.map((d) => [d.key, d.name]));
  let connectStatus = 201;
  let gate: Promise<void> | undefined;
  let open: () => void = () => undefined;
  let waiting = 0;
  let eventStatus = 200;
  let eventHeaders: Record<string, string> = {};
  const write = (stream: ReadableStreamDefaultController<Uint8Array>, event: object): void => stream.enqueue(encoder.encode(`: ping\n\ndata: ${JSON.stringify(event)}\n\n`));
  const send = (async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    calls.push(`${init.method ?? "GET"} ${path}`);
    if (path === "/api/account/computers" && init.method === "POST") {
      const body = JSON.parse(String(init.body)) as { name: string; key: string };
      bodies.push(body);
      return Response.json(connectStatus === 201 ? { id: await computerIdOf(body.key) } : { error: { message: "refused" } }, { status: connectStatus });
    }
    if (path === "/api/account/computers/events") {
      if (gate) { waiting++; await gate; }
      if (eventStatus !== 200) return new Response("", { status: eventStatus, headers: eventHeaders });
      let mine: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          mine = controller;
          streams.add(controller);
          write(controller, { t: "devices", devices: [...known].map(([key, name]) => ({ key, name })) });
          init.signal?.addEventListener("abort", () => { if (streams.delete(controller)) controller.error(new Error("aborted")); });
        },
        cancel() { streams.delete(mine); },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    }
    return Response.json({ ok: true });
  }) as unknown as typeof fetch;
  return {
    send, calls, bodies,
    followers: (): number => streams.size,
    refuseConnect(status: number): void { connectStatus = status; },
    refuseEvents(status: number, headers: Record<string, string> = {}): void { eventStatus = status; eventHeaders = headers; },
    hold(): void { gate = new Promise((done) => { open = done; }); },
    held: (): number => waiting,
    release(): void { gate = undefined; open(); },
    forget(key: string): void { known.delete(key); },
    push(event: ComputerEvent): void {
      if (event.t === "added") known.set(event.key, event.name);
      if (event.t === "removed") known.delete(event.key);
      for (const stream of streams) write(stream, event);
    },
    ping(): void { for (const stream of streams) stream.enqueue(encoder.encode(": ping\n\n")); },
    end(): void { for (const stream of [...streams]) { streams.delete(stream); stream.close(); } },
  };
}
