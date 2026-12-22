import type { Options } from "../args.ts";
import { paint } from "../render.ts";
import type { IO } from "../io.ts";
import type { Decision } from "../pairing.ts";
import { EXIT } from "./run.ts";
import type { EngineEvent } from "@navvied/protocol";
import { isConfigured } from "../config.ts";
import { leaveEngine } from "../conversation.ts";
import { viewEngine, type EngineView } from "../engine-view.ts";
import { engineRuns, reachEngine } from "../reach-engine.ts";

export const DEFAULT_SITE = "https://navvied.com";

export async function askToPair(io: IO, question: { origin: string; code: string }, withdrawn?: AbortSignal): Promise<Decision> {
  if (!io.choose) return "no";
  const answer = await io.choose(
    "Allow this website?",
    [
      { label: "Yes, this time", hint: "It can use navvied on this computer until you close navvied." },
      { label: "Yes, and remember this website", hint: "It connects by itself next time. You can remove it with navvied devices." },
      { label: "No" },
    ],
    0,
    {
      heading: [paint(io.color, "cyan", paint(io.color, "bold", "A website wants to use navvied on this computer")), question.origin],
      notice: [`Check that the code is the same in the browser: ${paint(io.color, "bold", question.code)}`, "If you did not just open this website, choose No."],
    },
    undefined,
    withdrawn,
  );
  return answer === 0 ? "once" : answer === 1 ? "always" : "no";
}

type Asking = Extract<EngineEvent, { ev: "device.asking" }>;

export async function webCommand(options: Options, io: IO): Promise<number> {
  const c = io.color;
  const ran = await engineRuns(io.env);
  const ended = Promise.withResolvers<number>();
  const asked = new Map<string, AbortController>();
  const answer = async (e: Asking): Promise<void> => {
    const withdrawn = new AbortController();
    asked.set(e.id, withdrawn);
    const choice = await askToPair(io, { origin: e.origin, code: e.code }, withdrawn.signal);
    asked.delete(e.id);
    if (!withdrawn.signal.aborted) view.send({ cmd: "device.answer", id: e.id, choice }, () => undefined);
  };
  const at = await (io.reach?.() ?? reachEngine(io.env));
  const view: EngineView = await viewEngine(at, {
    event: (e) => {
      if (e.ev === "device.asking") void answer(e);
      else if (e.ev === "device.asked") asked.get(e.id)?.abort();
    },
    lost: () => { io.stderr.write("error: navvied's engine stopped.\n"); ended.resolve(EXIT.failed); },
    fresh: () => undefined,
  }, "from now on");
  const made = await new Promise<Extract<EngineEvent, { ev: "web.link" }> | string>((done) => {
    view.send({ cmd: "web.link", ...(options.site ? { site: options.site } : {}) }, (e) => { if (e.ev === "web.link") done(e); else if (e.ev === "error") done(e.msg); });
  });
  if (typeof made === "string") { io.stderr.write(`error: ${made}\n`); await leaveEngine(view, ran, at); return EXIT.usage; }
  io.system.open(made.link);
  io.stderr.write(`\n  ${paint(c, "cyan", "⬢")} ${paint(c, "bold", "navvied is running on this computer")}\n\n  Opening ${paint(c, "bold", made.site)} in your browser.\n  It will ask you here, in this window, before it can connect.\n\n`);
  if (!isConfigured(options, io)) io.stderr.write("  No model is connected yet. Run navvied init in another window; this one picks it up by itself.\n\n");
  io.stderr.write(`  ${paint(c, "dim", "The page did not open? Open this address yourself. It carries the key, so keep it private:")}\n  ${paint(c, "dim", made.link)}\n\n  ${paint(c, "dim", "Press Ctrl+C to stop.")}\n`);
  const off = io.onInterrupt(() => { ended.resolve(EXIT.ok); });
  const code = await ended.promise;
  off();
  await leaveEngine(view, ran, at);
  return code;
}
