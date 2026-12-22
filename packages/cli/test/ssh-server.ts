import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "./helpers.ts";

const SSHD = "/usr/sbin/sshd";
export const sshServerHere = existsSync(SSHD);

const MAIN = join(import.meta.dir, "../src/main.ts");

/** A real sshd of this user on a free port of 127.0.0.1, whose sessions have a home of their own, with navvied there as `~/.local/bin/navvied`. */
export async function startSshServer(serverEnv: Record<string, string>) {
  const dir = tempDir(), home = join(dir, "home"), work = join(dir, "work");
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  mkdirSync(work, { recursive: true });
  const keygen = (name: string): void => { Bun.spawnSync(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", join(dir, name)]); };
  keygen("host");
  keygen("client");
  writeFileSync(join(dir, "auth"), readFileSync(join(dir, "client.pub")));
  writeFileSync(join(home, ".local", "bin", "navvied"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(MAIN)} "$@"\n`, { mode: 0o755 });
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const vars = { HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home, NAVVIED_GUEST_MODELS: "0", ...serverEnv };
  writeFileSync(join(dir, "sshd_config"), [
    `Port ${port}`, "ListenAddress 127.0.0.1", `HostKey ${join(dir, "host")}`, `AuthorizedKeysFile ${join(dir, "auth")}`, `PidFile ${join(dir, "pid")}`,
    "StrictModes no", "UsePAM no", "PasswordAuthentication no", "KbdInteractiveAuthentication no", "AllowTcpForwarding yes",
    `SetEnv ${Object.entries(vars).map(([k, v]) => `${k}=${v}`).join(" ")}`,
  ].join("\n"));
  const sshd = Bun.spawn([SSHD, "-D", "-e", "-f", join(dir, "sshd_config")], { stdout: "ignore", stderr: "pipe" });
  const config = join(dir, "ssh_config");
  writeFileSync(config, ["Host server", "  HostName 127.0.0.1", `  Port ${port}`, `  IdentityFile ${join(dir, "client")}`, `  UserKnownHostsFile ${join(dir, "known_hosts")}`, "  StrictHostKeyChecking ask", "  IdentitiesOnly yes", ""].join("\n"));
  let said = "";
  void (async () => { for await (const part of sshd.stderr) said += new TextDecoder().decode(part); })();
  const end = Date.now() + 10_000;
  while (!said.includes("Server listening") && Date.now() < end) await Bun.sleep(20);
  return { dir, home, work, config, command: `ssh -F ${config}`, said: () => said, stop: () => { sshd.kill(); Bun.spawnSync([process.execPath, MAIN, "engine", "stop"], { env: { ...process.env, ...vars }, stdout: "ignore", stderr: "ignore" }); } };
}
