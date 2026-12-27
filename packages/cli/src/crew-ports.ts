import type { EngineEvent } from "@navvied/protocol";
import type { AccountComputer } from "./account-client.ts";
import { AGENTS_ASK_MS } from "./away-agents.ts";
import type { CrewPort } from "./crew-screen.ts";
import type { Talk } from "./relay-client.ts";

export const FOLLOW_TALK_MS = 10 * 60_000;
export const FOLLOW_AGAIN_MS = 2_000;

export interface RemotePorts {
  computers(): Promise<AccountComputer[]>;
  talk(computer: string, send: object[], until: Talk["until"], timeoutMs: number, signal?: AbortSignal): Promise<{ ok: boolean; msg?: string }>;
  pause(ms: number): Promise<void>;
}

function follow(p: RemotePorts, computer: string, ev: string, cmd: object, on: (e: never) => void): () => void {
  const stopper = new AbortController();
  void (async () => {
    while (!stopper.signal.aborted) {
      await p.talk(computer, [cmd], (e) => { if (e.ev === ev) on(e as never); return undefined; }, FOLLOW_TALK_MS, stopper.signal);
      if (!stopper.signal.aborted) await p.pause(FOLLOW_AGAIN_MS);
    }
  })();
  return () => { stopper.abort(); };
}

export function awayPorts(p: RemotePorts): Promise<CrewPort[]> {
  return p.computers().catch((): AccountComputer[] => []).then((all) => all.map((c) => ({
    id: c.id,
    name: c.name,
    async ask<E extends EngineEvent["ev"]>(ev: E, ...cmds: object[]) {
      let got: Extract<EngineEvent, { ev: E }> | undefined;
      const done = await p.talk(c.id, cmds, (e) => {
        if (e.ev === ev && !e.added) { got = e as unknown as Extract<EngineEvent, { ev: E }>; return { ok: true }; }
        return e.ev === "error" ? { ok: false, msg: typeof e.msg === "string" ? e.msg : "refused" } : undefined;
      }, AGENTS_ASK_MS);
      if (got) return got;
      return done.msg === "unreachable" || done.msg === "no-answer" ? `${c.name} is not reachable.` : `${c.name} refused: ${done.msg ?? "unknown"}.`;
    },
    follow: (ev, cmd, on) => follow(p, c.id, ev, cmd, on),
  })));
}
