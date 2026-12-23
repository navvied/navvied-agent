import { parseEvent, type EngineEvent, type Stamped } from "@navvied/protocol";
import { FROM_NOW } from "@navvied/protocol";
import type { ToHub } from "./providers/link.ts";

const KEY_PROTOCOL = "navvied-key.";
const OPEN_WAIT_MS = 5_000;
const MOST_AWAITING_AN_ANSWER = 512;

export interface EngineAddress { port: number; token: string; pid?: number }

export interface ViewEvents { event(e: Stamped): void; lost(): void; fresh(): void }

export interface Seen { instance: string; seq: number; open?: string }

export interface EngineView { send: ToHub; connected(): boolean; seen(): Seen | undefined; close(): void }


export function viewEngine(at: EngineAddress, on: ViewEvents, seen?: Seen | "from now on"): Promise<EngineView> {
  const before = seen === "from now on" ? undefined : seen;
  const since = seen === "from now on" ? FROM_NOW : String(seen?.seq ?? 0);
  const address = `ws://127.0.0.1:${at.port}/ws?since=${since}${before ? `&instance=${encodeURIComponent(before.instance)}` : ""}${before?.open ? `&open=${encodeURIComponent(before.open)}` : ""}`;
  const socket = new WebSocket(address, [`${KEY_PROTOCOL}${at.token}`]);
  let known: Seen | undefined;
  const answers = new Map<string, (e: EngineEvent) => void>();
  let sent = 0, closedHere = false;
  const view: EngineView = {
    send: (command, reply) => {
      const req = String(++sent);
      answers.set(req, reply);
      if (answers.size > MOST_AWAITING_AN_ANSWER) answers.delete(answers.keys().next().value!);
      socket.send(JSON.stringify({ ...command, req }));
    },
    connected: () => socket.readyState === WebSocket.OPEN,
    seen: () => known,
    close: () => { closedHere = true; socket.close(); },
  };
  socket.addEventListener("message", (message) => {
    const parsed = typeof message.data === "string" ? parseEvent(message.data) : undefined;
    if (!parsed?.ok) return;
    const { req } = parsed.value as { req?: string };
    if ((parsed.value as { ev?: string }).ev === "engine") {
      const instance = (parsed.value as { instance?: string }).instance ?? "";
      if (before !== undefined && before.instance !== instance) on.fresh();
      known = { instance, seq: before?.instance === instance ? before.seq : 0 };
    } else if ("seq" in parsed.value) {
      known = { ...(known ?? { instance: "", seq: 0 }), seq: Math.max(known?.seq ?? 0, parsed.value.seq) };
    }
    const answer = req === undefined ? undefined : answers.get(req);
    if (answer) answer(parsed.value);
    else on.event(parsed.value);
  });
  return new Promise((resolve, reject) => {
    let opened = false;
    const unreachable = (): void => { clearTimeout(waiting); view.close(); reject(new Error(`navvied's engine could not be reached on port ${at.port}.`)); };
    const waiting = setTimeout(unreachable, OPEN_WAIT_MS);
    socket.addEventListener("open", () => { opened = true; clearTimeout(waiting); resolve(view); });
    socket.addEventListener("close", () => {
      if (!opened) unreachable();
      else if (!closedHere) on.lost();
    });
  });
}
