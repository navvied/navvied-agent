import type { Command, EngineEvent } from "@navvied/protocol";
import { reachEngine, type ReachOptions } from "./reach-engine.ts";

const NOTHING_TO_REPLAY = Number.MAX_SAFE_INTEGER;
const KEY_PROTOCOL = "navvied-key.";

export async function askEngine<T>(env: Record<string, string | undefined>, command: Command, answerIn: (e: EngineEvent) => T | undefined, options: ReachOptions = {}): Promise<T> {
  const { port, token } = await reachEngine(env, options);
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?since=${NOTHING_TO_REPLAY}`, [`${KEY_PROTOCOL}${token}`]);
  return new Promise<T>((resolve, reject) => {
    socket.onopen = () => { socket.send(JSON.stringify(command)); };
    socket.onmessage = (message) => {
      const event = JSON.parse(String(message.data)) as EngineEvent & { seq?: number };
      if (event.ev === "error" && event.seq === undefined) { reject(new Error(event.msg)); socket.close(); return; }
      const answer = answerIn(event);
      if (answer === undefined) return;
      resolve(answer);
      socket.close();
    };
    socket.onclose = () => { reject(new Error("navvied's engine closed the connection before it answered.")); };
  });
}
