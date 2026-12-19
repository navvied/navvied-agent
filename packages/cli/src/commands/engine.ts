import { PROTOCOL_VERSION, parseEvent } from "@navvied/protocol";
import { randomBytes } from "node:crypto";
import type { Options } from "../args.ts";
import { selfArgv } from "../create.ts";
import { enginePath } from "../config.ts";
import { engineAutostart, type Autostart } from "../engine-autostart.ts";
import { holdTheEngine, readEngineRecord, writeEngineRecord, type EngineRecord } from "../engine-registry.ts";
import { VERSION } from "../help.ts";
import type { IO } from "../io.ts";
import { ALREADY_RUNNING_EXIT, READY_LINE, engineAnswers, reachEngine } from "../reach-engine.ts";
import { startHttpServer, type HttpDeps, type HttpServer } from "./serve-http.ts";
import { EXIT } from "./run.ts";

const TOKEN_BYTES = 32;
const BUSY_EXIT = 74;
const CLOSES_WITHIN_MS = 10_000;
const KEY_PROTOCOL = "navvied-key.";
const STOPPED_LINE = "navvied-stopped";
const USAGE = "usage: navvied engine          run this computer's engine\n       navvied engine reach    start it if it is not running, and say where it listens\n       navvied engine autostart on|off   start it when you sign in, or no longer\n       navvied engine stop     stop it; --when-idle leaves it alone while it works, --wait <seconds> lets it finish first\n";

export async function startEngine(options: Options, io: IO, deps: HttpDeps = {}): Promise<{ ok: true; server: HttpServer; asked: Promise<void>; stop(): Promise<void> } | { ok: false; code: number; error: string }> {
  const lock = holdTheEngine(io.env);
  if (!lock) {
    const running = readEngineRecord(io.env);
    return { ok: false, code: ALREADY_RUNNING_EXIT, error: `navvied's engine is already running${running ? ` (process ${running.pid}, port ${running.port})` : ""}.` };
  }
  const asked = Promise.withResolvers<void>();
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  const listen = (port: number): ReturnType<typeof startHttpServer> => startHttpServer({ ...options, host: "127.0.0.1", port }, { ...io, env: { ...io.env, NAVVIED_SERVE_TOKEN: token } }, { ...deps, stop: asked.resolve });
  try {
    const started = await listenWherePossible(listen, readEngineRecord(io.env)?.port);
    if (!started.ok) { lock.release(); return { ok: false, code: EXIT.failed, error: started.error }; }
    writeEngineRecord(io.env, { pid: process.pid, port: started.server.port, token, version: VERSION, protocol: PROTOCOL_VERSION });
    return { ok: true, server: started.server, asked: asked.promise, stop: async () => { await started.server.stop(); lock.release(); } };
  } catch (error) {
    lock.release();
    throw error;
  }
}

async function listenWherePossible(listen: (port: number) => ReturnType<typeof startHttpServer>, last: number | undefined): ReturnType<typeof startHttpServer> {
  if (last === undefined) return listen(0);
  try { return await listen(last); } catch (error) {
    if ((error as { code?: string }).code !== "EADDRINUSE") throw error;
    return listen(0);
  }
}

export async function engineCommand(rest: string | undefined, options: Options, io: IO, stopSignal: Promise<void> = untilAsked(), autostart: () => Autostart = () => engineAutostart({ platform: process.platform, env: io.env, program: selfArgv() })): Promise<number> {
  if (rest === "reach") {
    try {
      const record = await reachEngine(io.env);
      io.stdout.write(`${READY_LINE} ${JSON.stringify({ port: record.port, registry: enginePath(io.env) })}\n`);
      return EXIT.ok;
    } catch (error) {
      io.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
      return EXIT.failed;
    }
  }
  if (rest === "stop") return stopEngine(options, io);
  if (rest !== undefined && rest.startsWith("autostart")) {
    const sub = rest.slice("autostart".length).trim();
    if (sub === "on" || sub === "off") return turnAutostart(sub, autostart(), io);
    io.stderr.write(`error: unknown engine autostart command "${sub}"\n${USAGE}`); return EXIT.usage;
  }
  if (rest !== undefined) { io.stderr.write(`error: unknown engine command "${rest}"\n${USAGE}`); return EXIT.usage; }
  const started = await startEngine(options, io);
  if (!started.ok) { io.stderr.write(`error: ${started.error}\n`); return started.code; }
  io.stderr.write(`navvied's engine is listening on port ${started.server.port}.\n`);
  await Promise.race([stopSignal, started.asked]);
  await started.stop();
  return EXIT.ok;
}

async function stopEngine(options: Options, io: IO): Promise<number> {
  const record = readEngineRecord(io.env);
  const was = record && (await engineAnswers(record)) ? await askToStop(record, options) : "none";
  if (was === "busy") { io.stderr.write("navvied is still working.\n"); return BUSY_EXIT; }
  const place = was === "running" ? holdTheEngine(io.env, CLOSES_WITHIN_MS) : undefined;
  place?.release();
  if (was === "lost" || (was === "running" && !place)) { io.stderr.write("error: navvied's engine did not answer.\n"); return EXIT.failed; }
  io.stdout.write(`${STOPPED_LINE} ${JSON.stringify({ was })}\n`);
  return EXIT.ok;
}

function askToStop(record: EngineRecord, options: Options): Promise<"running" | "busy" | "lost"> {
  const waitSeconds = options.waitSeconds ?? 0;
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${record.port}/ws?since=${Number.MAX_SAFE_INTEGER}`, [`${KEY_PROTOCOL}${record.token}`]);
    let stopping = false;
    const end = (answer: "running" | "busy" | "lost"): void => { clearTimeout(limit); resolve(answer); socket.close(); };
    const limit = setTimeout(() => end("lost"), waitSeconds * 1000 + CLOSES_WITHIN_MS);
    socket.addEventListener("open", () => socket.send(JSON.stringify({ cmd: "engine.stop", ...(options.whenIdle ? { whenIdle: true, waitSeconds } : {}) })));
    socket.addEventListener("message", (message) => {
      const said = parseEvent(String(message.data));
      if (said.ok && said.value.ev === "engine.busy") end("busy");
      if (said.ok && said.value.ev === "engine.stopping") stopping = true;
    });
    socket.addEventListener("close", () => end(stopping ? "running" : "lost"));
  });
}

function turnAutostart(to: "on" | "off", autostart: Autostart, io: IO): number {
  const answer = to === "on" ? autostart.on() : autostart.off();
  if (!answer.ok) { io.stderr.write(`error: ${answer.error}\n`); return EXIT.failed; }
  io.stdout.write(to === "on" ? "navvied's engine starts when you sign in.\n" : "navvied's engine no longer starts when you sign in.\n");
  return EXIT.ok;
}

const untilAsked = (): Promise<void> => new Promise((resolve) => {
  process.once("SIGINT", () => resolve());
  process.once("SIGTERM", () => resolve());
});
