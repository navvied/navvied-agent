import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SkillBook, loadSkills } from "@navvied/engine";
import { FolderBook } from "../src/folders.ts";
import { PluginState, SkillTrust } from "../src/plugins.ts";
import { SandboxState } from "../src/sandbox.ts";
import { SessionMetaFile } from "../src/session-meta.ts";
import { DraftStore } from "../src/drafts.ts";
import { ToolUsage } from "../src/tools-info.ts";
import { HOOK_MS, hook, removeTree } from "../../protocol/test/support/cleanup.ts";
import { changeConfig, saveModel } from "../src/config.ts";
import { ensureFile } from "../src/memory-ui.ts";
import { DeviceStore, type Grant } from "../src/devices.ts";
import { createHub } from "../src/commands/hub.ts";
import { pluginStatePath } from "../src/config.ts";
import { fakeIO } from "./helpers.ts";

const dir = mkdtempSync(join(tmpdir(), "navvied-saved-"));
afterAll(hook("saved-with-care removes what it made", async () => { await removeTree(dir); }), HOOK_MS);

describe("a change inside a change", () => {
  test("a save made while the configuration is being changed fails at once instead of being erased by the outer one", () => {
    const config = join(dir, "config.json");
    const began = performance.now();
    expect(() => changeConfig(config, () => { saveModel(config, "inner", { baseUrl: "http://127.0.0.1:1/v1", model: "x" }); })).toThrow("would be lost");
    expect(performance.now() - began).toBeLessThan(2_000);
  });
});

describe("a file the person may already have", () => {
  test("opening a notes file never writes over the notes that are in it", () => {
    const file = join(dir, "notes.md");
    writeFileSync(file, "my notes\n");
    ensureFile(file, "# header\n");
    expect(readFileSync(file, "utf8")).toBe("my notes\n");
  });
});

describe.skipIf(process.platform === "win32")("a skill is the person's own file", () => {
  test("changing it keeps the mode each of its files has, and a new one is not made private", () => {
    const project = join(dir, "skills");
    const book = new SkillBook({ project, ledger: join(dir, "ledger.jsonl") });
    const text = "---\nname: release-notes\ndescription: Writes the notes of a release.\n---\n1. Group the changes.\n";
    expect(book.edit({ action: "create", name: "release-notes", scope: "project", text }, "agent", false, [])).toContain("Created");
    const skill = join(project, "release-notes", "SKILL.md"), plain = join(dir, "plain");
    writeFileSync(plain, "x");
    mkdirSync(join(dir, "plain-folder"));
    const asTheirOwn = statSync(plain).mode & 0o777;
    expect(statSync(skill).mode & 0o777).toBe(asTheirOwn);
    expect(statSync(join(project, "release-notes")).mode & 0o777).toBe(statSync(join(dir, "plain-folder")).mode & 0o777);
    const script = join(project, "release-notes", "run.sh");
    writeFileSync(script, "#!/bin/sh\n");
    chmodSync(script, 0o755);
    expect(book.edit({ action: "patch", name: "release-notes", old: "Group", replace: "Sort" }, "agent", false, loadSkills({ project: [project] }))).toContain("Changed");
    expect([statSync(script).mode & 0o777, statSync(skill).mode & 0o777]).toEqual([0o755, asTheirOwn]);
    expect(readFileSync(skill, "utf8")).toContain("Sort the changes");
  });
});

describe("a save that is refused is told to the person, and only a convenience goes on without it", () => {
  const unwritable = (name: string): string => { const folder = mkdtempSync(join(dir, `${name}-`)); chmodSync(folder, 0o500); locked.push(folder); return join(folder, "state.json"); };
  const locked: string[] = [];
  afterAll(() => { for (const folder of locked) chmodSync(folder, 0o700); });

  test.skipIf(process.platform === "win32")("a change of the configuration answers with the reason instead of throwing", () => {
    const saved = saveModel(unwritable("config"), "m", { baseUrl: "http://127.0.0.1:1/v1", model: "m" } as never);
    expect(saved.ok ? "" : saved.error).toContain("was not saved");
  });

  test.skipIf(process.platform === "win32")("turning a tool off, a choice about a skill, the sandbox and a rename say they were not saved", () => {
    expect(() => new PluginState(unwritable("plugins")).set("tool:Bash", false)).toThrow("was not saved");
    expect(() => new SkillTrust(unwritable("trust")).answer({ name: "s", hash: "h" }, false)).toThrow("was not saved");
    expect(() => new SandboxState(unwritable("sandbox")).set({ on: false })).toThrow("was not saved");
    expect(() => new SessionMetaFile(unwritable("meta")).update((m) => { m.pinned.push("x"); })).toThrow("was not saved");
  });

  test.skipIf(process.platform === "win32")("counting a tool use, a folder worked in, a draft and an unread mark go on without it, and say so in the log", async () => {
    const warned: string[] = [];
    const hear = (warning: Error): void => { warned.push(warning.message); };
    process.on("warning", hear);
    try {
      expect(() => new ToolUsage(unwritable("usage")).add("Read")).not.toThrow();
      expect(() => new FolderBook(unwritable("folders")).used(dir)).not.toThrow();
      expect(() => new DraftStore(unwritable("drafts")).set("k", "text")).not.toThrow();
      expect(() => new SessionMetaFile(unwritable("unread")).mark((m) => { m.unread.push("x"); })).not.toThrow();
      await new Promise((done) => setImmediate(done));
      expect(warned.filter((w) => w.includes("was not saved"))).toHaveLength(4);
    } finally { process.off("warning", hear); }
  });
});

describe("a refused save reaches the person who asked", () => {
  test.skipIf(process.platform === "win32")("turning a tool off from a window answers that it was not saved, and the program goes on", async () => {
    const state = mkdtempSync(join(dir, "hub-state-")), work = mkdtempSync(join(dir, "hub-work-"));
    const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state };
    mkdirSync(dirname(pluginStatePath(env)), { recursive: true });
    chmodSync(dirname(pluginStatePath(env)), 0o500);
    const hub = createHub({ json: false, yes: false, thinking: false, cwd: work }, fakeIO({ env }).io, { watch: false });
    const told: string[] = [];
    try {
      expect(() => hub.command(JSON.stringify({ cmd: "tool.toggle", name: "Bash", enabled: false }), (line) => { told.push(line); })).not.toThrow();
      expect(told.join("")).toContain("was not saved");
    } finally {
      chmodSync(dirname(pluginStatePath(env)), 0o700);
      await hub.stop();
    }
  });

  test.skipIf(process.platform === "win32")("only the person at this computer is told where the file is: a window from elsewhere gets its name alone", async () => {
    const state = mkdtempSync(join(dir, "who-state-")), work = mkdtempSync(join(dir, "who-work-"));
    const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state };
    mkdirSync(dirname(pluginStatePath(env)), { recursive: true });
    chmodSync(dirname(pluginStatePath(env)), 0o500);
    const devices = new DeviceStore(join(work, "devices.json"));
    devices.add({ id: "website", kind: "site", label: "website", createdAt: 1 });
    const hub = createHub({ json: false, yes: false, thinking: false, cwd: work }, fakeIO({ env }).io, { watch: false, devices });
    const refusalFor = (who: { owner?: true; leaves?: true; grant?: Grant }): string => {
      const heard: string[] = [];
      const window = hub.attach({ ...who, send: (line) => { heard.push(String(line)); } }, 0);
      const before = heard.length;
      window.command(JSON.stringify({ cmd: "tool.toggle", name: "Bash", enabled: false }));
      window.detach();
      return heard.slice(before).filter((line) => line.includes("was not saved")).join("");
    };
    try {
      const here = refusalFor({ owner: true });
      expect(here).toContain(pluginStatePath(env));
      for (const elsewhere of [refusalFor({}), refusalFor({ owner: true, leaves: true }), refusalFor({ grant: devices.grant("website") })]) {
        expect(elsewhere).toContain("plugins.json was not saved");
        expect(elsewhere).not.toContain(state);
      }
    } finally {
      chmodSync(dirname(pluginStatePath(env)), 0o700);
      await hub.stop();
    }
  });
});
