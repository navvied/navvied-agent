import { writeAtomically } from "@navvied/engine";
import { existsSync, rmSync } from "node:fs";
import type { A2aPeerInfo, A2aTokenInfo, EngineEvent, Result } from "@navvied/protocol";
import { PEER_NAME, type A2aPeer } from "./a2a-config.ts";
import { OWN_TOKEN_FILE_SAID, namesOwnFile } from "./a2a-peers.ts";
import { TOKEN_SYNC_MS } from "./a2a-relay.ts";
import { PeerTokens } from "./a2a-tokens.ts";
import { a2aPeerTokenPath, a2aTokensPath, configPath, loadConfig, saveA2a, type Env } from "./config.ts";

export interface A2aPlaces { env: Env; flag?: string }

const settingsOf = (places: A2aPlaces): string => configPath(places.env, places.flag);

export function addToken(tokens: PeerTokens, name: string): Result<{ token: string }> {
  const made = tokens.add(name);
  return made.ok ? { ok: true, value: { token: made.token } } : made;
}

export function revokeToken(tokens: PeerTokens, name: string): Result<null> {
  return tokens.revoke(name) === undefined ? { ok: false, error: `no agent is called "${name}"` } : { ok: true, value: null };
}

const peerInfo = (name: string, p: A2aPeer): A2aPeerInfo => ({ name, url: p.url, token: p.tokenEnv !== undefined || p.tokenFile !== undefined, ...(p.timeoutSeconds ? { timeoutSeconds: p.timeoutSeconds } : {}) });
const tokenInfo = (t: { name: string; createdAt: number; lastUsed?: number }): A2aTokenInfo => ({ name: t.name, createdAt: t.createdAt, ...(t.lastUsed ? { lastUsed: t.lastUsed } : {}) });

export function a2aList(places: A2aPlaces): Extract<EngineEvent, { ev: "a2a" }> {
  const file = loadConfig(settingsOf(places), places.env);
  const peers = file.ok ? Object.entries(file.value?.a2a?.peers ?? {}).map(([name, p]) => peerInfo(name, p)) : [];
  return { ev: "a2a", peers, tokens: new PeerTokens(a2aTokensPath(places.env)).list().map(tokenInfo), syncSeconds: TOKEN_SYNC_MS / 1000 };
}

function keepToken(path: string, token: string): void {
  writeAtomically(path, `${token}\n`);
}

export interface PeerForm { name: string; url: string; token?: string; tokenEnv?: string; tokenFile?: string; timeoutSeconds?: number }

export function addPeer(places: A2aPlaces, form: PeerForm): Result<null> {
  if (!PEER_NAME.test(form.name)) return { ok: false, error: `"${form.name}" is not a name: use letters, digits, dots, dashes or underscores (at most 32)` };
  if (!form.token && !form.tokenEnv && form.tokenFile && namesOwnFile(form.tokenFile, places.env, form.name, places.flag)) return { ok: false, error: OWN_TOKEN_FILE_SAID };
  const own = a2aPeerTokenPath(places.env, form.name);
  try { if (form.token) keepToken(own, form.token); } catch (e) { return { ok: false, error: `the token could not be kept: ${e instanceof Error ? e.message : String(e)}` }; }
  const saved = saveA2a(settingsOf(places), (a2a) => {
    const was = a2a.peers[form.name];
    const next: A2aPeer = { url: form.url, ...(form.timeoutSeconds ? { timeoutSeconds: form.timeoutSeconds } : {}) };
    if (form.token) next.tokenFile = own;
    else if (form.tokenEnv) next.tokenEnv = form.tokenEnv;
    else if (form.tokenFile) next.tokenFile = form.tokenFile;
    else { if (was?.tokenEnv) next.tokenEnv = was.tokenEnv; if (was?.tokenFile) next.tokenFile = was.tokenFile; }
    a2a.peers[form.name] = next;
  });
  return saved.ok ? { ok: true, value: null } : saved;
}

export function removePeer(places: A2aPlaces, name: string): Result<null> {
  const file = loadConfig(settingsOf(places), places.env);
  if (!file.ok) return file;
  if (!file.value?.a2a?.peers[name]) return { ok: false, error: `no agent is called "${name}"` };
  const saved = saveA2a(settingsOf(places), (a2a) => { delete a2a.peers[name]; });
  if (!saved.ok) return saved;
  const own = a2aPeerTokenPath(places.env, name);
  if (file.value.a2a.peers[name]!.tokenFile === own && existsSync(own)) rmSync(own, { force: true });
  return { ok: true, value: null };
}
