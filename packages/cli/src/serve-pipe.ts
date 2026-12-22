import { LineSplitter } from "@navvied/protocol";
import type { Options } from "./args.ts";
import { launchOf } from "./conversation.ts";
import type { IO } from "./io.ts";
import { engineRuns, reachEngine } from "./reach-engine.ts";
import { untilGone } from "./stop-engine.ts";

const FROM_NOW_ON = Number.MAX_SAFE_INTEGER;
const VIEW = "the-view";
const LEAVE = "leaving";
const LOST = "navvied's engine stopped before the work was done.";
const FOR_THE_PIPE_ONLY = new Set(["viewing", "idle"]);

type Said = { ev?: string; req?: string; model?: object | null; error?: string; msg?: string };

const errorLine = (msg: string): string => `${JSON.stringify({ ev: "error", msg })}\n`;

async function* linesOf(input: AsyncIterable<string>, said: (msg: string) => void): AsyncGenerator<string> {
  const splitter = new LineSplitter();
  for await (const chunk of input) {
    try { yield* splitter.push(chunk); } catch (error) { said(error instanceof Error ? error.message : String(error)); }
  }
  yield* splitter.flush();
}

const environmentIn = (line: string | undefined): Record<string, string> => {
  try {
    const given = JSON.parse(line ?? "") as unknown;
    return typeof given === "object" && given !== null ? Object.fromEntries(Object.entries(given).filter((v): v is [string, string] => typeof v[1] === "string")) : {};
  } catch { return {}; }
};

export async function servePipe(options: Options, io: IO): Promise<"done" | "lost" | "no model"> {
  const lines = linesOf(io.stdin, (msg) => { io.stdout.write(errorLine(msg)); });
  const given = options.envFromStdin ? environmentIn((await lines.next()).value) : {};
  const ran = options.keep === true || await engineRuns(io.env);
  const at = await (io.reach?.() ?? reachEngine(io.env));
  const socket = new WebSocket(`ws://127.0.0.1:${at.port}/ws?since=${FROM_NOW_ON}`, [`navvied-key.${at.token}`]);
  const opened = Promise.withResolvers<string | undefined>(), left = Promise.withResolvers<boolean>(), lost = Promise.withResolvers<"lost">();
  const first: string[] = [];
  let synced = "", passing = false, working = false, leaving = false, atRest = (): void => {};
  socket.onopen = () => { socket.send(JSON.stringify({ ...launchOf(options, { ...io, env: { ...io.env, ...given } }), req: VIEW })); };
  socket.onclose = () => {
    left.resolve();
    if (!leaving) { io.stdout.write(errorLine(LOST)); lost.resolve("lost"); }
  };
  socket.onmessage = ({ data }) => {
    const { req, ...said } = JSON.parse(String(data)) as Said;
    if (req === LEAVE) { left.resolve(said.ev === "engine.stopping"); return; }
    if (said.ev === "idle") { working = false; atRest(); }
    if (req === VIEW && said.ev === "viewing") opened.resolve(said.model ? undefined : said.error ?? "no model is connected yet. Run navvied init to connect one.");
    if (FOR_THE_PIPE_ONLY.has(said.ev ?? "")) return;
    const line = `${JSON.stringify({ ...said, ...(req !== undefined && req !== VIEW ? { req } : {}) })}\n`;
    if (passing) io.stdout.write(line); else if (said.ev === "synced") synced = line; else first.push(line);
  };
  const leave = async (): Promise<void> => {
    leaving = true;
    const stopping = !ran && socket.readyState === WebSocket.OPEN && (socket.send(JSON.stringify({ cmd: "engine.stop", whenIdle: true, ifAlone: true, req: LEAVE })), await left.promise);
    socket.close();
    if (stopping) await untilGone(at.pid);
  };

  const failed = await Promise.race([opened.promise, lost.promise]);
  if (failed === "lost") return "lost";
  if (failed !== undefined) {
    io.stdout.write(errorLine(failed));
    io.stderr.write(`error: ${failed}\n`);
    await leave();
    return "no model";
  }
  passing = true;
  io.stdout.write(first.join("") + synced);

  const pass = (line: string): void => {
    if (/"cmd"\s*:\s*"prompt"/.test(line)) working = true;
    socket.send(line);
  };
  const read = async (): Promise<"read"> => {
    for await (const line of lines) pass(line);
    if (working) await new Promise<void>((done) => { atRest = done; });
    return "read";
  };
  const off = io.onInterrupt(() => { socket.send(JSON.stringify({ cmd: "cancel" })); });
  const ended = await Promise.race([read(), lost.promise]);
  off();
  if (ended === "lost") return "lost";
  await leave();
  return "done";
}
