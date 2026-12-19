import { lockedChange, oneOf, readState, shaped, writeAtomically } from "@navvied/engine";
import { spawnSync } from "@navvied/engine";
import { dockerBackend, localBackend, sshBackend, type Backend } from "@navvied/engine";
import type { BackendInfo } from "@navvied/protocol";
import type { TerminalConfig } from "./config.ts";

const ORDER = ["local", "docker", "ssh"] as const;
type Id = (typeof ORDER)[number];
const DEFAULT_IMAGE = "debian:stable-slim";

const holdsChoice = shaped({ backend: oneOf(...ORDER) });

export class TerminalState {
  constructor(private readonly file: string) {}
  chosen(): Id {
    return readState<{ backend: Id }>(this.file, holdsChoice)?.backend ?? "local";
  }
  set(backend: Id): void {
    lockedChange(this.file, () => writeAtomically(this.file, JSON.stringify({ version: 1, backend })));
  }
}

export type Probe = (program: string) => boolean;
const KEEP_MS = 30_000;
const seen = new Map<string, { ok: boolean; at: number }>();
const has: Probe = (program) => {
  const known = seen.get(program);
  if (known && Date.now() - known.at < KEEP_MS) return known.ok;
  let ok = false;
  try { ok = spawnSync(program, ["--version"], { stdio: "ignore", timeout: 5000, windowsHide: true }).status === 0; } catch { /* not there */ }
  seen.set(program, { ok, at: Date.now() });
  return ok;
};
const containerProgram = (probe: Probe): string | undefined => ["docker", "podman"].find(probe);

export function listBackends(state: TerminalState, config: TerminalConfig | undefined, probe: Probe = has): BackendInfo[] {
  const using = state.chosen();
  const program = containerProgram(probe);
  const ssh = config?.ssh;
  const sshReady = ssh !== undefined && probe("ssh");
  return [
    { id: "local", label: "This computer", about: "Run commands directly on this computer. No isolation.", ready: true, using: using === "local" },
    { id: "docker", label: "Docker or Podman", about: "Run commands in an isolated container that keeps its files between commands.", ready: program !== undefined, using: using === "docker", ...(program ? {} : { hint: "Docker or Podman was not found. Install Docker Desktop, docker-ce or Podman." }) },
    { id: "ssh", label: "Another computer (SSH)", about: "Run commands on another computer over SSH.", ready: sshReady, using: using === "ssh", ...(sshReady ? {} : { hint: ssh ? "The ssh program was not found on this computer." : 'Add "terminal": { "ssh": { "host": "…" } } to config.json.' }) },
  ];
}

export function backendFor(state: TerminalState, config: TerminalConfig | undefined, probe: Probe = has): Backend {
  const chosen = state.chosen();
  if (chosen === "docker") { const program = containerProgram(probe); if (program) return dockerBackend({ program, image: config?.docker?.image ?? DEFAULT_IMAGE }); }
  if (chosen === "ssh" && config?.ssh) return sshBackend(config.ssh);
  return localBackend;
}
