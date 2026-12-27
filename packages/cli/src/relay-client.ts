import { Opener, Sealer, offerLink, signRelayHello } from "@navvied/protocol";
import type { ComputerIdentity } from "./computer-identity.ts";
import { PING_EVERY_MS, type SocketLike } from "./relay-link.ts";

export interface Talk {
  url: string;
  computer: string;
  identity: () => Promise<ComputerIdentity>;
  send: object[];
  until: (event: Record<string, unknown>) => { ok: boolean; msg?: string } | undefined;
  timeoutMs?: number;
  pingMs?: number;
  open?: (url: string) => SocketLike;
  signal?: AbortSignal;
}

const WAIT_MS = 20_000;

export async function talkToComputer(t: Talk): Promise<{ ok: boolean; msg?: string }> {
  let identity: ComputerIdentity;
  try { identity = await t.identity(); } catch { return { ok: false, msg: "unreachable" }; }
  return new Promise((resolve) => {
    const socket = (t.open ?? ((u) => new WebSocket(u) as unknown as SocketLike))(t.url);
    let over = false;
    let waiting = false;
    let offer: Awaited<ReturnType<typeof offerLink>> | undefined;
    let channel: { sealer: Sealer; opener: Opener } | undefined;
    let sent = false;
    let incoming: Promise<void> = Promise.resolve();
    let outgoing: Promise<void> = Promise.resolve();
    const finish = (result: { ok: boolean; msg?: string }): void => { if (over) return; over = true; clearTimeout(timer); clearInterval(keepHeard); socket.close(); resolve(result); };
    const timer = setTimeout(() => finish({ ok: false, msg: waiting && !channel ? "unreachable" : "no-answer" }), t.timeoutMs ?? WAIT_MS);
    const keepHeard = setInterval(() => { if (channel) wire({ t: "ping" }); }, t.pingMs ?? PING_EVERY_MS);
    t.signal?.addEventListener("abort", () => finish({ ok: true, msg: "stopped" }), { once: true });
    if (t.signal?.aborted) finish({ ok: true, msg: "stopped" });
    const wire = (value: object): void => { try { socket.send(JSON.stringify(value)); } catch { finish({ ok: false, msg: "unreachable" }); } };
    const queue = (value: object): void => { outgoing = outgoing.then(async () => wire({ t: "d", d: await channel!.sealer.seal(JSON.stringify(value)) })); };
    const heard = async (frame: string): Promise<void> => {
      if (!channel) {
        const link = await offer!.finish(frame);
        channel = { sealer: new Sealer(link, "client"), opener: new Opener(link, "engine") };
        queue({ navvied: "hello", since: 0 });
        return;
      }
      for (const line of (await channel.opener.open(frame)).split("\n")) if (line.trim()) said(JSON.parse(line) as Record<string, unknown>);
    };
    const said = (event: Record<string, unknown>): void => {
      if (over) return;
      if (event.ev === "error" && !sent) { finish({ ok: false, msg: "not-allowed" }); return; }
      if (event.ev === "alive" && !sent) { sent = true; for (const command of t.send) queue(command); return; }
      const answer = t.until(event);
      if (answer) finish(answer);
    };
    const control = async (msg: { t?: unknown; n?: unknown }): Promise<void> => {
      if (msg.t === "challenge" && typeof msg.n === "string") wire({ t: "hello", role: "client", c: t.computer, k: identity.publicKey, s: await signRelayHello(identity, { nonce: msg.n, role: "client", channel: t.computer }) });
      else if (msg.t === "waiting") { if (offer) finish({ ok: false, msg: "unreachable" }); waiting = true; }
      else if (msg.t === "ready" && !offer) { waiting = false; offer = await offerLink(identity, t.computer); wire({ t: "d", d: offer.frame }); }
      else if (msg.t === "error") finish({ ok: false, msg: "unreachable" });
    };
    socket.onmessage = (e) => {
      let msg: { t?: unknown; n?: unknown; d?: unknown };
      try { msg = JSON.parse(String(e.data)); } catch { return; }
      const frame = msg.t === "d" && typeof msg.d === "string" ? msg.d : undefined;
      incoming = incoming.then(() => (frame !== undefined ? heard(frame) : control(msg))).catch(() => finish({ ok: false, msg: "unreachable" }));
    };
    socket.onclose = () => finish({ ok: false, msg: "unreachable" });
    socket.onopen = null;
    socket.onerror = () => undefined;
  });
}
