import { PROTOCOL_VERSION } from "@navvied/protocol";
import { randomBytes } from "node:crypto";
import { registerSecrets } from "@navvied/engine";
import type { Options } from "../args.ts";
import { selfArgv } from "../create.ts";
import { changeConfig, configPath, enginePath, loadConfig, updateStampPath } from "../config.ts";
import { autoUpdate } from "./auto-update.ts";
import { engineAutostart, type Autostart } from "../engine-autostart.ts";
import { holdTheEngine, readEngineRecord, writeEngineRecord, type EngineRecord } from "../engine-registry.ts";
import { VERSION } from "../help.ts";
import { hideOwnOutput, registerStateSecrets, tellTheKeeper } from "../engine-log.ts";
import type { IO } from "../io.ts";
import { ALREADY_RUNNING_EXIT, READY_LINE, engineAnswers, reachEngine, stopWaitFor } from "../reach-engine.ts";
import { startHttpServer, type HttpDeps, type HttpServer } from "./serve-http.ts";
import { askToStop, untilGone } from "../stop-engine.ts";
import { giveTheEngineAConsole } from "../own-console.ts";
import { EXIT } from "./run.ts";

const TOKEN_BYTES = 32;
const BUSY_EXIT = 74;
const STOPPED_LINE = "navvied-stopped";
const UPDATE_EVERY_MS = 6 * 3_600_000;
export const UPDATED_EXIT = 76;
const USAGE = "usage: navvied engine          run this computer's engine\n       navvied engine reach    start it if it is not running, and say where it listens\n       navvied engine autostart on|off   start it when you sign in, or no longer\n       navvied engine stop     stop it; --when-idle leaves it alone while it works, --wait <seconds> lets it finish first\n";

export async function startEngine(options: Options, io: IO, deps: HttpDeps = {}): Promise<{ ok: true; server: HttpServer; asked: Promise<void>; stop(): Promise<void> } | { ok: false; code: number; error: string }> {
  const lock = holdTheEngine(io.env);
  if (!lock) {
    const running = readEngineRecord(io.env);
    return { ok: false, code: ALREADY_RUNNING_EXIT, error: `navvied's engine is already running${running ? ` (process ${running.pid}, port ${running.port})` : ""}.` };
  }
  const asked = Promise.withResolvers<void>();
  const token = io.env.NAVVIED_SERVE_TOKEN ?? randomBytes(TOKEN_BYTES).toString("base64url");
  registerSecrets([token]);
  registerStateSecrets(io.env);
  const listen = (port: number): ReturnType<typeof startHttpServer> => startHttpServer({ ...options, host: options.host ?? "127.0.0.1", port }, { ...io, engineLog: io.stderr, env: { ...io.env, NAVVIED_SERVE_TOKEN: token } }, { ...deps, engine: true, stop: asked.resolve });
  try {
    const started = await (options.port === undefined ? listenWherePossible(listen, readEngineRecord(io.env)?.port) : listen(options.port));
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
    if (sub === "on" || sub === "off") return turnAutostart(sub, autostart(), io, options.config);
    io.stderr.write(`error: unknown engine autostart command "${sub}"\n${USAGE}`); return EXIT.usage;
  }
  if (rest !== undefined) { io.stderr.write(`error: unknown engine command "${rest}"\n${USAGE}`); return EXIT.usage; }
  hideOwnOutput(io.env);
  tellTheKeeper(io.env);
  const ownConsole = giveTheEngineAConsole();
  if (ownConsole === "not made" || ownConsole === "made visible") io.stderr.write(`navvied's engine: its own console was ${ownConsole === "not made" ? "not made, so every program it starts opens one of its own" : "made visible"}.\n`);
  const started = await startEngine(options, io, { autostart });
  if (!started.ok) { io.stderr.write(`error: ${started.error}\n`); return started.code; }
  io.stderr.write(`navvied's engine is listening on port ${started.server.port}.\n`);
  const newer = keepCurrent(options, io);
  await Promise.race([stopSignal, started.asked]);
  newer.stop();
  await started.stop();
  if (!newer.installed()) return EXIT.ok;
  if (io.env.INVOCATION_ID) return UPDATED_EXIT;
  await handOverToTheNewer(io);
  return EXIT.ok;
}

function keepCurrent(options: Options, io: IO): { installed(): boolean; stop(): void } {
  let installed = false;
  const check = (): void => {
    const file = loadConfig(configPath(io.env, options.config));
    void autoUpdate({ env: io.env, fetch: io.fetch, exe: process.execPath, stamp: updateStampPath(io.env), enabled: file.ok ? file.value?.autoUpdate : undefined }).then((r) => {
      if (r !== "updated") return;
      installed = true;
      io.stderr.write("navvied's engine: a newer version is installed; it takes over when no work is running.\n");
      const record = readEngineRecord(io.env);
      if (record) void askToStop(record, { whenIdle: true, waitSeconds: stopWaitFor(record.version) });
    });
  };
  check();
  const timer = setInterval(check, UPDATE_EVERY_MS);
  return { installed: () => installed, stop: () => clearInterval(timer) };
}

async function handOverToTheNewer(io: IO): Promise<void> {
  try { await reachEngine(io.env); } catch (error) { io.stderr.write(`navvied's engine: the newer version did not start: ${error instanceof Error ? error.message : String(error)}\n`); }
}

async function stopEngine(options: Options, io: IO): Promise<number> {
  const record = readEngineRecord(io.env);
  const was = record && (await engineAnswers(record)) ? await askToStop(record, options) : "none";
  if (was === "busy") { io.stderr.write("navvied is still working.\n"); return BUSY_EXIT; }
  if (was === "refused") { io.stderr.write("error: navvied's engine refused to stop.\n"); return EXIT.failed; }
  const gone = was !== "running" || (await untilGone(record?.pid));
  if (was === "lost" || !gone) { io.stderr.write("error: navvied's engine did not answer.\n"); return EXIT.failed; }
  io.stdout.write(`${STOPPED_LINE} ${JSON.stringify({ was })}\n`);
  return EXIT.ok;
}


function turnAutostart(to: "on" | "off", autostart: Autostart, io: IO, config?: string): number {
  const answer = to === "on" ? autostart.on() : autostart.off();
  if (!answer.ok) { io.stderr.write(`error: ${answer.error}\n`); return EXIT.failed; }
  const kept = changeConfig(configPath(io.env, config), (c) => { c.autostart = to === "on"; });
  if (!kept.ok) { io.stderr.write(`error: ${kept.error}\n`); return EXIT.failed; }
  io.stdout.write(to === "on" ? "navvied's engine starts when you sign in.\n" : "navvied's engine no longer starts when you sign in.\n");
  return EXIT.ok;
}

const untilAsked = (): Promise<void> => new Promise((resolve) => {
  process.on("SIGINT", () => resolve());
  process.on("SIGTERM", () => resolve());
});
