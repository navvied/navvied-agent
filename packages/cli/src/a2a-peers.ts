import { readFileSync, realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import { askPeer, type PeerBook, type PeerTarget } from "@navvied/engine";
import type { A2aPeer } from "./a2a-config.ts";
import { a2aPeerTokenPath, configPath, personalFolder, stateDir, type Env } from "./config.ts";

const DEFAULT_SECONDS = 120;

export const OWN_TOKEN_FILE_SAID = "A token file cannot be one of navvied's own files. Keep the token in a file of its own, outside navvied's folders.";

const realOf = (path: string): string => { try { return realpathSync(path); } catch { return resolve(path); } };

export function namesOwnFile(file: string, env: Env, peer: string, flag?: string): boolean {
  const target = realOf(file);
  if (target === realOf(a2aPeerTokenPath(env, peer))) return false;
  return [stateDir(env), personalFolder(env, flag), configPath(env, flag)].map(realOf).some((own) => target === own || target.startsWith(own + sep));
}

export function tokenOf(peer: A2aPeer, env: Env, name: string, flag?: string): string | undefined {
  if (peer.tokenEnv) return env[peer.tokenEnv]?.trim() || undefined;
  if (!peer.tokenFile) return undefined;
  if (namesOwnFile(peer.tokenFile, env, name, flag)) throw new Error(OWN_TOKEN_FILE_SAID);
  try { return readFileSync(peer.tokenFile, "utf8").trim() || undefined; } catch { return undefined; }
}

export function peerBook(peers: Record<string, A2aPeer>, env: Env, fetcher: typeof fetch, sleep?: (ms: number) => Promise<void>, flag?: string): PeerBook {
  return {
    names: Object.keys(peers),
    ask(name, message, context, signal) {
      const peer = peers[name];
      if (!peer) return Promise.reject(new Error(`there is no agent "${name}"`));
      const target: PeerTarget = { name, url: peer.url, token: () => tokenOf(peer, env, name, flag), timeoutMs: (peer.timeoutSeconds ?? DEFAULT_SECONDS) * 1000 };
      return askPeer(target, message, context, { fetch: fetcher, signal, ...(sleep ? { sleep } : {}) });
    },
  };
}
