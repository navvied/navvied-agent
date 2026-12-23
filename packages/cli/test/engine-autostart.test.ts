import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { engineAutostart, startWithTheComputer, type Autostart, type AutostartRun } from "../src/engine-autostart.ts";
import { remove, tempDir } from "./helpers.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach(remove));

function world(platform: NodeJS.Platform, answers: (line: string) => { status: number; said?: string } = () => ({ status: 0 }), env: Record<string, string> = {}) {
  const home = tempDir();
  dirs.push(home);
  const ran: string[][] = [];
  const run: AutostartRun = (file, args) => {
    ran.push([file, ...args]);
    const { status, said = "" } = answers([file, ...args].join(" "));
    return { status, said };
  };
  const program = [platform === "win32" ? "C:\\Users\\Ana Maria\\navvied\\navvied.exe" : "/home/ana maria/.navvied/bin/navvied"];
  return { home, ran, program, autostart: engineAutostart({ platform, env: { HOME: home, ...env }, run, program }) };
}

const unit = (home: string): string => join(home, ".config", "systemd", "user", "navvied-engine.service");
const agent = (home: string): string => join(home, "Library", "LaunchAgents", "com.navvied.engine.plist");

describe("starting the engine when the person signs in, on Linux", () => {
  test("turning it on writes one user service that runs the engine, and enables it", () => {
    const w = world("linux");
    expect(w.autostart.on()).toEqual({ ok: true });
    const text = readFileSync(unit(w.home), "utf8");
    expect(text).toContain('ExecStart="/home/ana maria/.navvied/bin/navvied" "engine"\n');
    expect(text).toContain("Restart=on-failure\n");
    expect(text).toContain("RestartPreventExitStatus=75\n");
    expect(text).toContain("WantedBy=default.target\n");
    expect(w.ran).toEqual([["systemctl", "--user", "daemon-reload"], ["systemctl", "--user", "enable", "navvied-engine.service"]]);
  });

  test("a path with a percent sign, a dollar sign, a quote or a backslash reaches the service unchanged", () => {
    const home = tempDir();
    dirs.push(home);
    const odd = engineAutostart({ platform: "linux", env: { HOME: home }, run: () => ({ status: 0, said: "" }), program: ['/tmp/100% $HOME "mine"\\navvied'] });
    odd.on();
    expect(readFileSync(unit(home), "utf8")).toContain('ExecStart="/tmp/100%% $$HOME \\"mine\\"\\\\navvied" "engine"\n');
  });

  test("the person's own configuration folder is used when it is set", () => {
    const folder = tempDir();
    dirs.push(folder);
    const w = world("linux", () => ({ status: 0 }), { XDG_CONFIG_HOME: folder });
    w.autostart.on();
    expect(existsSync(join(folder, "systemd", "user", "navvied-engine.service"))).toBe(true);
  });

  test("where the system refuses to enable it, nothing is left behind and the reason is said", () => {
    const w = world("linux", (line) => (line.includes("enable") ? { status: 1, said: "Failed to connect to bus: No such file or directory\n" } : { status: 0 }));
    const answer = w.autostart.on();
    expect(answer).toEqual({ ok: false, error: "Starting at sign-in could not be turned on: Failed to connect to bus: No such file or directory" });
    expect(existsSync(unit(w.home))).toBe(false);
  });

  test("turning it off disables the service and removes it; turning it off again changes nothing", () => {
    const w = world("linux");
    w.autostart.on();
    w.ran.length = 0;
    expect(w.autostart.off()).toEqual({ ok: true });
    expect(existsSync(unit(w.home))).toBe(false);
    expect(w.ran).toEqual([["systemctl", "--user", "disable", "navvied-engine.service"], ["systemctl", "--user", "daemon-reload"]]);
    w.ran.length = 0;
    expect(w.autostart.off()).toEqual({ ok: true });
    expect(w.ran).toEqual([]);
  });

  test("it is on only when the service is there and the system has it enabled", () => {
    let enabled = 0;
    const w = world("linux", (line) => ({ status: line.includes("is-enabled") ? enabled : 0 }));
    expect(w.autostart.isOn()).toBe(false);
    w.autostart.on();
    expect(w.autostart.isOn()).toBe(true);
    enabled = 1;
    expect(w.autostart.isOn()).toBe(false);
  });
});

describe("starting the engine when the person signs in, on macOS", () => {
  test("turning it on writes one login agent that runs the engine once at sign-in, and loads nothing now", () => {
    const home = tempDir();
    dirs.push(home);
    const mac = engineAutostart({ platform: "darwin", env: { HOME: home }, run: () => { throw new Error("nothing is run"); }, program: ["/Users/a&b <c>/navvied"] });
    expect(mac.isOn()).toBe(false);
    expect(mac.on()).toEqual({ ok: true });
    const text = readFileSync(agent(home), "utf8");
    expect(text).toContain("<key>Label</key>\n  <string>com.navvied.engine</string>");
    expect(text).toContain("<array>\n    <string>/Users/a&amp;b &lt;c&gt;/navvied</string>\n    <string>engine</string>\n  </array>");
    expect(text).toContain("<key>RunAtLoad</key>\n  <true/>");
    expect(text).not.toContain("KeepAlive");
    expect(mac.isOn()).toBe(true);
    expect(mac.off()).toEqual({ ok: true });
    expect(mac.isOn()).toBe(false);
    expect(mac.off()).toEqual({ ok: true });
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a folder that cannot be written is said, not thrown", () => {
    const w = world("darwin");
    mkdirSync(join(w.home, "Library", "LaunchAgents"), { recursive: true });
    chmodSync(join(w.home, "Library", "LaunchAgents"), 0o500);
    try {
      const answer = w.autostart.on();
      expect(answer.ok).toBe(false);
      expect(!answer.ok && answer.error).toStartWith("Starting at sign-in could not be turned on: ");
    } finally { chmodSync(join(w.home, "Library", "LaunchAgents"), 0o700); }
  });

  test.skipIf(process.platform === "win32")("the agent file is readable by others but written by its owner alone", () => {
    const w = world("darwin");
    w.autostart.on();
    expect(statSync(agent(w.home)).mode & 0o022).toBe(0);
  });
});

describe("starting the engine when the person signs in, on Windows", () => {
  const KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

  test("turning it on sets one Run entry that starts the engine with no console window", () => {
    const w = world("win32");
    expect(w.autostart.on()).toEqual({ ok: true });
    expect(w.ran).toEqual([["reg", "add", KEY, "/v", "NavviedEngine", "/t", "REG_SZ", "/d", 'conhost.exe --headless "C:\\Users\\Ana Maria\\navvied\\navvied.exe" "engine"', "/f"]]);
  });

  test("it is on when the entry is there, and turning it off removes it only then", () => {
    let there = 1;
    const w = world("win32", (line) => ({ status: line.startsWith("reg query") ? there : 0 }));
    expect(w.autostart.isOn()).toBe(false);
    expect(w.autostart.off()).toEqual({ ok: true });
    expect(w.ran.some((c) => c[1] === "delete")).toBe(false);
    there = 0;
    expect(w.autostart.isOn()).toBe(true);
    expect(w.autostart.off()).toEqual({ ok: true });
    expect(w.ran.at(-1)).toEqual(["reg", "delete", KEY, "/v", "NavviedEngine", "/f"]);
  });

  test("a refusal of the system is said in one sentence", () => {
    const w = world("win32", () => ({ status: 1, said: "ERROR: Access is denied.\r\n" }));
    expect(w.autostart.on()).toEqual({ ok: false, error: "Starting at sign-in could not be turned on: ERROR: Access is denied." });
  });
});

test("a system with no way to start things at sign-in says so", () => {
  const w = world("freebsd");
  expect(w.autostart.on()).toEqual({ ok: false, error: "Starting at sign-in could not be turned on: this system is not supported." });
  expect(w.autostart.isOn()).toBe(false);
});

describe("signing in to an account", () => {
  const recorder = () => {
    const did: string[] = [];
    const autostart = (): Autostart => ({ on: () => { did.push("on"); return { ok: true }; }, off: () => { did.push("off"); return { ok: true }; }, isOn: () => did.at(-1) === "on" });
    return { did, autostart };
  };

  test("makes the engine start with the computer, so the computer can be reached from anywhere", () => {
    const r = recorder();
    startWithTheComputer(undefined, r.autostart, () => undefined);
    expect(r.did).toEqual(["on"]);
  });

  test("leaves it off when the person turned it off", () => {
    const r = recorder();
    startWithTheComputer(false, r.autostart, () => undefined);
    expect(r.did).toEqual([]);
  });

  test("says why when the system refuses, and goes on", () => {
    const said: string[] = [];
    startWithTheComputer(undefined, () => ({ on: () => ({ ok: false, error: "no permission" }), off: () => ({ ok: true }), isOn: () => false }), (line) => said.push(line));
    expect(said.join("")).toContain("no permission");
  });
});
