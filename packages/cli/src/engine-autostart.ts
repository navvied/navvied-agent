import { spawnSync, writeAtomically } from "@navvied/engine";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { ALREADY_RUNNING_EXIT } from "./reach-engine.ts";

const ENGINE_ARGUMENT = "engine";
const SYSTEM_TOOL_MS = 15_000;
const READABLE_BY_ALL = 0o644;
const SYSTEMD_UNIT = "navvied-engine.service";
const LAUNCH_LABEL = "com.navvied.engine";
const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_VALUE = "NavviedEngine";
const WITHOUT_A_CONSOLE_WINDOW = "conhost.exe --headless";

export type AutostartRun = (file: string, args: readonly string[]) => { status: number | null; said: string };
export type AutostartAnswer = { ok: true } | { ok: false; error: string };
export interface Autostart { on(): AutostartAnswer; off(): AutostartAnswer; isOn(): boolean }
export interface AutostartOptions { platform: NodeJS.Platform; env: Record<string, string | undefined>; program: readonly string[]; run?: AutostartRun }

const systemRun: AutostartRun = (file, args) => {
  const ran = spawnSync(file, args, { encoding: "utf8", timeout: SYSTEM_TOOL_MS, windowsHide: true });
  return { status: ran.status, said: ran.error ? ran.error.message : `${ran.stderr}${ran.stdout}` };
};

class Refused extends Error {}

function answer(turned: "on" | "off", work: () => void): AutostartAnswer {
  try { work(); return { ok: true }; } catch (error) {
    const why = (error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.message : String(error));
    return { ok: false, error: `Starting at sign-in could not be turned ${turned}: ${why}` };
  }
}

function must(run: AutostartRun, file: string, args: readonly string[]): void {
  const { status, said } = run(file, args);
  if (status !== 0) throw new Refused(said.trim().split(/\r?\n/)[0] || "the system refused it");
}

function save(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeAtomically(file, text, { mode: READABLE_BY_ALL });
}

const systemdWord = (word: string): string => `"${word.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;

const systemdUnit = (words: readonly string[]): string =>
  `[Unit]\nDescription=navvied engine\n\n[Service]\nExecStart=${words.map(systemdWord).join(" ")}\nRestart=on-failure\nRestartPreventExitStatus=${ALREADY_RUNNING_EXIT}\n\n[Install]\nWantedBy=default.target\n`;

function onLinux(o: AutostartOptions, run: AutostartRun, words: readonly string[]): Autostart {
  const file = join(o.env.XDG_CONFIG_HOME || join(o.env.HOME ?? "", ".config"), "systemd", "user", SYSTEMD_UNIT);
  const systemctl = (...args: string[]): void => must(run, "systemctl", ["--user", ...args]);
  return {
    isOn: () => existsSync(file) && run("systemctl", ["--user", "is-enabled", SYSTEMD_UNIT]).status === 0,
    on: () => answer("on", () => {
      save(file, systemdUnit(words));
      try { systemctl("daemon-reload"); systemctl("enable", SYSTEMD_UNIT); } catch (error) { rmSync(file, { force: true }); throw error; }
    }),
    off: () => answer("off", () => {
      if (!existsSync(file)) return;
      systemctl("disable", SYSTEMD_UNIT);
      rmSync(file, { force: true });
      systemctl("daemon-reload");
    }),
  };
}

const xmlText = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const launchAgent = (words: readonly string[]): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n  <key>Label</key>\n  <string>${LAUNCH_LABEL}</string>\n  <key>ProgramArguments</key>\n  <array>\n${words.map((word) => `    <string>${xmlText(word)}</string>\n`).join("")}  </array>\n  <key>RunAtLoad</key>\n  <true/>\n</dict>\n</plist>\n`;

function onMac(o: AutostartOptions, words: readonly string[]): Autostart {
  const file = join(o.env.HOME ?? "", "Library", "LaunchAgents", `${LAUNCH_LABEL}.plist`);
  return {
    isOn: () => existsSync(file),
    on: () => answer("on", () => save(file, launchAgent(words))),
    off: () => answer("off", () => rmSync(file, { force: true })),
  };
}

function onWindows(run: AutostartRun, words: readonly string[]): Autostart {
  const isOn = (): boolean => run("reg", ["query", RUN_KEY, "/v", RUN_VALUE]).status === 0;
  const command = `${WITHOUT_A_CONSOLE_WINDOW} ${words.map((word) => `"${word}"`).join(" ")}`;
  return {
    isOn,
    on: () => answer("on", () => must(run, "reg", ["add", RUN_KEY, "/v", RUN_VALUE, "/t", "REG_SZ", "/d", command, "/f"])),
    off: () => answer("off", () => { if (isOn()) must(run, "reg", ["delete", RUN_KEY, "/v", RUN_VALUE, "/f"]); }),
  };
}

const unsupported: Autostart = {
  isOn: () => false,
  on: () => ({ ok: false, error: "Starting at sign-in could not be turned on: this system is not supported." }),
  off: () => ({ ok: true }),
};

export function engineAutostart(o: AutostartOptions): Autostart {
  const run = o.run ?? systemRun;
  const words = [...o.program, ENGINE_ARGUMENT];
  if (o.platform === "linux") return onLinux(o, run, words);
  if (o.platform === "darwin") return onMac(o, words);
  if (o.platform === "win32") return onWindows(run, words);
  return unsupported;
}

export function startWithTheComputer(chosen: boolean | undefined, autostart: () => Autostart, report: (line: string) => void): void {
  if (chosen === false) return;
  const made = autostart().on();
  if (!made.ok) report(`navvied: the engine could not be set to start with this computer: ${made.error}\n`);
}
