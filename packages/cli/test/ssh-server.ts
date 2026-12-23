import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "./helpers.ts";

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
  const configFor = (port: number): string[] => [
    `Port ${port}`, "ListenAddress 127.0.0.1", `HostKey ${join(dir, "host")}`, `AuthorizedKeysFile ${join(dir, "auth")}`, `PidFile ${join(dir, "pid")}`,
    "StrictModes no", "UsePAM no", "PasswordAuthentication no", "KbdInteractiveAuthentication no", "AllowTcpForwarding yes",
    `SetEnv ${Object.entries(vars).map(([k, v]) => `${k}=${v}`).join(" ")}`,
  ];
  const { sshd, port, said } = await listening(dir, configFor);
  const config = join(dir, "ssh_config");
  writeFileSync(config, ["Host server", "  HostName 127.0.0.1", `  Port ${port}`, `  IdentityFile ${join(dir, "client")}`, `  UserKnownHostsFile ${join(dir, "known_hosts")}`, "  StrictHostKeyChecking ask", "  IdentitiesOnly yes", ""].join("\n"));
  return { dir, home, work, config, command: `ssh -F ${config}`, said, stop: () => { sshd.kill(); Bun.spawnSync([process.execPath, MAIN, "engine", "stop"], { env: { ...process.env, ...vars }, stdout: "ignore", stderr: "ignore" }); } };
}

const BIND_TRIES = 5;

const freePort = (): number => {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = probe.port;
  probe.stop(true);
  return port;
};

async function listening(dir: string, configFor: (port: number) => string[]): Promise<{ sshd: ReturnType<typeof Bun.spawn>; port: number; said: () => string }> {
  for (let attempt = 1; ; attempt++) {
    const port = freePort();
    writeFileSync(join(dir, "sshd_config"), configFor(port).join("\n"));
    const sshd = Bun.spawn([SSHD, "-D", "-e", "-f", join(dir, "sshd_config")], { stdout: "ignore", stderr: "pipe" });
    let said = "";
    const reader = (sshd.stderr as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    while (!said.includes("Server listening")) {
      const { done, value } = await reader.read();
      if (done) break;
      said += decoder.decode(value);
    }
    if (said.includes("Server listening")) {
      void (async () => { for (;;) { const { done, value } = await reader.read(); if (done) return; said += decoder.decode(value); } })();
      return { sshd, port, said: () => said };
    }
    if (attempt >= BIND_TRIES) throw new Error(`sshd did not start: ${said.trim()}`);
  }
}

