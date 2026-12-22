import type { Command, EngineEvent, Result } from "@navvied/protocol";
import { resolve } from "node:path";
import type { Options } from "./args.ts";
import { viewEngine, type EngineAddress, type EngineView } from "./engine-view.ts";
import { untilGone } from "./stop-engine.ts";
import type { IO } from "./io.ts";
import { engineRuns, reachEngine } from "./reach-engine.ts";

const LOST = "navvied's engine stopped before the work was done.";
const OF_THE_WORK: ReadonlySet<EngineEvent["ev"]> = new Set<EngineEvent["ev"]>([
  "approval", "browser", "caps", "checkpoints", "done", "dropped", "error", "hook", "job", "loaded", "mcp.signin", "notice", "phase", "plan", "plan_proposal", "question", "queued", "restore", "retry", "session", "state.refused",
  "taken", "text", "thought", "thought_end", "tool", "usage", "user",
]);

export interface Conversation {
  handle(command: Command): void;
  idle(): Promise<void>;
  leave(): Promise<void>;
}

export type OpenConversation = (options: Options, io: IO, emit: (e: EngineEvent) => void) => Promise<Result<Conversation>>;

export const launchOf = (options: Options, io: IO): Extract<Command, { cmd: "view" }> => ({
  cmd: "view", folder: resolve(options.cwd ?? process.cwd()),
  ...(options.kind ? { kind: options.kind } : {}), ...(options.config ? { config: resolve(options.config) } : {}), ...(options.model ? { model: options.model } : {}),
  ...(options.session ? { session: options.session } : {}), ...(options.maxSteps ? { maxSteps: options.maxSteps } : {}),
  env: Object.fromEntries(Object.entries(io.env).filter((v): v is [string, string] => v[1] !== undefined)),
});

export async function leaveEngine(view: EngineView, ran: boolean, at: EngineAddress): Promise<void> {
  const stopping = !ran && view.connected() && await new Promise<boolean>((done) => { view.send({ cmd: "engine.stop", whenIdle: true, ifAlone: true }, (e) => done(e.ev === "engine.stopping")); });
  view.close();
  if (stopping) await untilGone(at.pid);
}

export const openConversation: OpenConversation = async (options, io, emit) => {
  const ran = await engineRuns(io.env);
  const at = await (io.reach?.() ?? reachEngine(io.env));
  const atRest = new Set<() => void>();
  let working = 0, left = false;
  const rest = (): void => { working = Math.max(0, working - 1); if (!working) { atRest.forEach((done) => done()); atRest.clear(); } };
  const take = (e: EngineEvent): void => {
    if (e.ev === "idle") rest();
    if (!left && (e as { bg?: string }).bg === undefined && OF_THE_WORK.has(e.ev)) emit(e);
  };
  const lost = (): void => {
    if (left) return;
    if (working) emit({ ev: "error", msg: LOST });
    working = 0;
    rest();
  };
  const view: EngineView = await viewEngine(at, { event: take, lost, fresh: () => undefined }, "from now on");
  if (options.answers) view.send({ cmd: "window", questions: true }, take);
  const leave = async (): Promise<void> => {
    left = true;
    await leaveEngine(view, ran, at);
  };
  const opened = await new Promise<Extract<EngineEvent, { ev: "viewing" }> | string>((done) => {
    view.send({ ...launchOf(options, io), mine: true }, (e) => { if (e.ev === "viewing") done(e); else if (e.ev === "error") done(e.msg); else take(e); });
  });
  if (typeof opened === "string" || !opened.model) { await leave(); return { ok: false, error: typeof opened === "string" ? opened : opened.error ?? "no model is connected yet. Run navvied init to connect one." }; }
  if (opened.held) emit({ ev: "notice", msg: opened.held });
  return {
    ok: true,
    value: {
      handle(command) {
        const starts = command.cmd === "prompt", answered = command.cmd === "checkpoints" || command.cmd === "restore";
        if (starts || answered) working++;
        view.send(command, (e) => { take(e); if (answered && (e.ev === command.cmd || e.ev === "error")) rest(); });
      },
      idle: () => (working ? new Promise((done) => { atRest.add(done); }) : Promise.resolve()),
      leave,
    },
  };
};
