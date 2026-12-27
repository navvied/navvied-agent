import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { tempDir } from "./helpers.ts";
import { sharedConnections } from "../src/ssh-link.ts";

const MASTER_EXIT_MS = 5_000;

const SSHD = "/usr/sbin/sshd";
export const sshServerHere = existsSync(SSHD);

const MAIN = join(import.meta.dir, "../src/main.ts");

export async function startSshServer(serverEnv: Record<string, string>) {
  const dir = tempDir(), home = join(dir, "home"), work = join(dir, "work");
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  mkdirSync(work, { recursive: true });
  const keygen = (name: string): void => { Bun.spawnSync(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", join(dir, name)]); };
  keygen("host");
  keygen("client");
  writeFileSync(join(dir, "auth"), readFileSync(join(dir, "client.pub")));
  writeFileSync(join(home, ".local", "bin", "navvied"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(MAIN)} "$@"\n`, { mode: 0o755 });
  const vars = { HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home, NAVVIED_GUEST_MODELS: "0", ...serverEnv };
  writeFileSync(join(dir, "sshd_config"), [
    `HostKey ${join(dir, "host")}`, `AuthorizedKeysFile ${join(dir, "auth")}`, `PidFile ${join(dir, "pid")}`,
    "StrictModes no", "UsePAM no", "PasswordAuthentication no", "KbdInteractiveAuthentication no", "AllowTcpForwarding yes",
    `SetEnv ${Object.entries(vars).map(([k, v]) => `${k}=${v}`).join(" ")}`,
  ].join("\n"));
  const { port, stop } = await (SERVES_EACH_CONNECTION ? servingEachConnection : servingAsDaemon)(join(dir, "sshd_config"));
  const config = join(dir, "ssh_config");
  writeFileSync(config, ["Host server", "  HostName 127.0.0.1", `  Port ${port}`, `  IdentityFile ${join(dir, "client")}`, `  UserKnownHostsFile ${join(dir, "known_hosts")}`, "  StrictHostKeyChecking ask", "  IdentitiesOnly yes", ""].join("\n"));
  return {
    dir, home, work, config, command: `ssh -F ${config}`,
    stop: async (): Promise<void> => {
      const shared = sharedConnections(process.getuid!());
      if (shared) Bun.spawnSync(["ssh", "-F", config, "-o", `ControlPath=${join(shared, "%C")}`, "-O", "exit", "server"], { stdout: "ignore", stderr: "ignore", timeout: MASTER_EXIT_MS });
      await stop();
      Bun.spawnSync([process.execPath, MAIN, "engine", "stop"], { env: { ...process.env, ...vars }, stdout: "ignore", stderr: "ignore" });
    },
  };
}

const NO_SUCH_GROUP = "ESRCH";

function killGroup(leader: number): void {
  try { process.kill(-leader, "SIGKILL"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== NO_SUCH_GROUP) throw error; }
}

const exited = (sshd: ChildProcess): Promise<void> => new Promise((done) => { if (sshd.exitCode !== null || sshd.signalCode !== null) done(); else sshd.once("exit", () => done()); });

const SERVES_EACH_CONNECTION = process.platform !== "darwin";
const DAEMON_START_TRIES = 5;

const freePort = (): number => {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = probe.port;
  probe.stop(true);
  return port;
};

async function servingAsDaemon(sshdConfig: string): Promise<{ port: number; stop(): Promise<void> }> {
  const common = readFileSync(sshdConfig, "utf8");
  for (let attempt = 1; ; attempt++) {
    const port = freePort();
    writeFileSync(sshdConfig, `Port ${port}\nListenAddress 127.0.0.1\n${common}`);
    const sshd = spawn(SSHD, ["-D", "-e", "-f", sshdConfig], { stdio: ["ignore", "ignore", "pipe"], detached: true });
    let said = "";
    const listening = await new Promise<boolean>((done) => {
      sshd.stderr!.on("data", (d: Buffer) => { said += d.toString(); if (said.includes("Server listening")) done(true); });
      sshd.once("exit", () => done(false));
    });
    if (listening) return { port, stop: async () => { killGroup(sshd.pid!); await exited(sshd); } };
    if (attempt >= DAEMON_START_TRIES) throw new Error(`sshd did not start: ${said.trim()}`);
  }
}

async function servingEachConnection(sshdConfig: string): Promise<{ port: number; stop(): Promise<void> }> {
  const sessions: ChildProcess[] = [];
  const serve = (socket: Socket): void => {
    const sshd = spawn(SSHD, ["-i", "-f", sshdConfig], { stdio: ["pipe", "pipe", "ignore"], detached: true });
    sessions.push(sshd);
    socket.pipe(sshd.stdin!);
    sshd.stdout!.pipe(socket);
    socket.on("error", () => socket.destroy());
    sshd.stdin!.on("error", () => socket.destroy());
    sshd.on("exit", () => socket.destroy());
  };
  const listener = createServer(serve);
  await new Promise<void>((listening) => listener.listen(0, "127.0.0.1", listening));
  return {
    port: (listener.address() as AddressInfo).port,
    stop: async () => {
      const closed = new Promise<void>((done) => listener.close(() => done()));
      for (const sshd of sessions) killGroup(sshd.pid!);
      await Promise.all([closed, ...sessions.map(exited)]);
    },
  };
}
