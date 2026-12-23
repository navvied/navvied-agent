import { parseEvent } from "@navvied/protocol";
import type { EngineRecord } from "./engine-registry.ts";

export const CLOSES_WITHIN_MS = 10_000;
const KEY_PROTOCOL = "navvied-key.";
const LOOK_AGAIN_MS = 20;

const isRunning = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as { code?: string }).code === "EPERM"; }
};

export async function untilGone(pid: number | undefined): Promise<boolean> {
  if (pid === undefined || pid === process.pid) return true;
  const end = Date.now() + CLOSES_WITHIN_MS;
  while (isRunning(pid)) {
    if (Date.now() > end) return false;
    await new Promise((done) => setTimeout(done, LOOK_AGAIN_MS));
  }
  return true;
}

export function askToStop(record: EngineRecord, options: { whenIdle?: boolean; waitSeconds?: number; listenMs?: number }): Promise<"running" | "busy" | "lost" | "waiting"> {
  const waitSeconds = options.waitSeconds ?? 0;
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${record.port}/ws?since=${Number.MAX_SAFE_INTEGER}`, [`${KEY_PROTOCOL}${record.token}`]);
    let stopping = false, over = false;
    const end = (answer: "running" | "busy" | "lost" | "waiting"): void => { if (over) return; over = true; clearTimeout(limit); resolve(answer); socket.close(); };
    const limit = options.listenMs === undefined ? setTimeout(() => end("lost"), waitSeconds * 1000 + CLOSES_WITHIN_MS) : setTimeout(() => end(stopping ? "running" : "waiting"), options.listenMs);
    socket.addEventListener("open", () => socket.send(JSON.stringify({ cmd: "engine.stop", ...(options.whenIdle ? { whenIdle: true, waitSeconds } : {}) })));
    socket.addEventListener("message", (message) => {
      const said = parseEvent(String(message.data));
      if (said.ok && said.value.ev === "engine.busy") end("busy");
      if (said.ok && said.value.ev === "engine.stopping") stopping = true;
    });
    socket.addEventListener("close", () => end(stopping ? "running" : "lost"));
  });
}
