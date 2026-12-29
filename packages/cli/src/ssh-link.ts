import { ChildEnv, spawn, writeAtomically, type ChildProcess } from "@navvied/engine";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Place } from "./places.ts";

type Env = Record<string, string | undefined>;

export const ASKPASS_URL = "NAVVIED_ASKPASS";
const KEEP_ALIVE_S = 15;
const MISSED_BEFORE_LOST = 3;
const ASKPASS_FILE = { posix: "askpass", win32: "askpass.cmd" } as const;

export interface Forward { remote: number; local: number }

const SHARED_BASE = "/tmp";
const SOCKET_PATH_LIMIT = 104;
const CONNECTION_HASH_LENGTH = 40;
const OPEN_TO_OTHERS = 0o077;

export function sharedConnections(uid: number, base = SHARED_BASE): string | undefined {
  const folder = join(base, `navvied-ssh-${uid}`);
  if (folder.length + 1 + CONNECTION_HASH_LENGTH >= SOCKET_PATH_LIMIT) return undefined;
  try { mkdirSync(folder, { mode: 0o700 }); } catch (error) { if ((error as { code?: string }).code !== "EEXIST") return undefined; }
  const made = lstatSync(folder, { throwIfNoEntry: false });
  return made?.isDirectory() && made.uid === uid && (made.mode & OPEN_TO_OTHERS) === 0 ? folder : undefined;
}

export const sharingOptions = (folder: string | undefined, keptOpenSeconds: number): string[] =>
  folder ? ["-o", "ControlMaster=auto", "-o", `ControlPath=${join(folder, "%C")}`, "-o", `ControlPersist=${keptOpenSeconds}`] : [];

const quoted = (word: string, windows: boolean): string => (windows ? `"${word.replace(/"/g, '""')}"` : `'${word.replace(/'/g, `'\\''`)}'`);

export function askpassFile(dir: string, self: readonly string[], platform: NodeJS.Platform = process.platform): string {
  const windows = platform === "win32";
  const file = join(dir, windows ? ASKPASS_FILE.win32 : ASKPASS_FILE.posix);
  const call = [...self, "askpass"].map((w) => quoted(w, windows)).join(" ");
  const text = windows ? `@echo off\r\n${call} %*\r\n` : `#!/bin/sh\nexec ${call} "$@"\n`;
  let had = "";
  try { had = readFileSync(file, "utf8"); } catch { /* written below */ }
  if (had !== text) writeAtomically(file, text, { mode: 0o700 });
  return file;
}

export function sshArgv(place: Place, remote: readonly string[], env: Env, forward?: Forward): string[] {
  const [program = "ssh", ...own] = (env.NAVVIED_SSH_COMMAND ?? "ssh").trim().split(/\s+/);
  return [
    program, ...own, "-T", "-o", `ServerAliveInterval=${KEEP_ALIVE_S}`, "-o", `ServerAliveCountMax=${MISSED_BEFORE_LOST}`,
    ...(place.port ? ["-p", String(place.port)] : []), ...(place.key ? ["-i", place.key] : []),
    ...(forward ? ["-o", "ExitOnForwardFailure=yes", "-R", `127.0.0.1:${forward.remote}:127.0.0.1:${forward.local}`] : []),
    place.host, "--", ...remote,
  ];
}

export function openSsh(argv: readonly string[], env: Env, askpass: { file: string; url: string }): ChildProcess {
  const [program, ...args] = argv;
  return spawn(program!, args, {
    env: ChildEnv.scrubbed(env).with({ SSH_ASKPASS: askpass.file, SSH_ASKPASS_REQUIRE: "force", [ASKPASS_URL]: askpass.url, DISPLAY: env.DISPLAY ?? "navvied" }),
    stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
  });
}
