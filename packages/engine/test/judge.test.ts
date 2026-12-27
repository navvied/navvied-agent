import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PermMode } from "@navvied/protocol";
import { Rules, judge, nativePaths, type JudgeInput } from "../src/index.ts";
import { touchesSettings } from "../src/judge.ts";

const cwd = "/work/project";
const call = (mode: PermMode, tool: string, args: Record<string, unknown>, more: Partial<JudgeInput> = {}) =>
  judge({ mode, tool: { name: tool, readOnly: ["Read", "Grep", "Glob", "WebFetch"].includes(tool) }, args, cwd, allowed: new Set(), knownUrl: () => true, ...more });
const kinds = (tool: string, args: Record<string, unknown>) => (["ask", "edits", "plan", "auto", "bypass"] as const).map((m) => call(m, tool, args).kind).join(" ");

describe("navvied's own folders", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "navvied-judge-home-"))).split("\\").join("/"), state = `${home}/.local/state/navvied`, config = `${home}/.config/navvied`, custom = `${home}/work/my-config`;
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  const own = { folders: [state, config], paths: [`${custom}/config.json`, `${custom}/skills`], seeds: [], shown: [], masked: [state], open: [`${state}/attachments`, `${state}/jobs`, `${state}/chat/files`, `${state}/copies`, `${state}/tools`] }, paths = { ...nativePaths, home };
  const of = (mode: PermMode, tool: string, args: Record<string, unknown>) => call(mode, tool, args, { own, paths, rules: new Rules({ allow: ["Bash(*)", "Write(*)"], ask: [], deny: [] }, cwd), allowed: new Set(["risk:navvied-settings"]) });
  const held = (j: ReturnType<typeof of>): boolean => j.kind === "stop" || (j.kind === "ask" && j.settings === true);
  test("a tool write anywhere under them is asked about in every mode, even Bypass, an allow rule or an earlier yes (or stopped where navvied never does it); Plan stops it", () => {
    const files = ["engine.json", "schedules.json", "places.json", "hosted-models.json", "guest-models.json", "a2a-tokens.json", "computer-key.json", "folders.json", "sessions/abc.json", "a2a-peers/docs.token", "skill-trust.json"].map((f) => `${state}/${f}`);
    for (const file of [...files, `${config}/config.json`, `${config}/skills/x/SKILL.md`, `${custom}/config.json`]) {
      for (const mode of ["ask", "edits", "auto", "bypass"] as const) expect(held(of(mode, "Write", { file_path: file, content: "x" }))).toBe(true);
      expect(of("plan", "Write", { file_path: file, content: "x" }).kind).toBe("stop");
    }
    for (const command of [`echo x > ${state}/places.json`, "cp a ~/.config/navvied/config.json", "printf x >> $HOME/.local/state/navvied/engine.json", 'echo x > "$HOME"/.local/state/navvied/engine.json', "echo x > '${HOME}/.local/state/navvied/folders.json'", `echo x > ${home}/work/../.local/state/navvied/schedules.json`, "cd /tmp && echo x >~/.local/state//navvied/./places.json"]) expect(held(of("bypass", "Bash", { command }))).toBe(true);
  });
  test("a command's paths are worked out conservatively: cd chains, XDG folders, globs and command substitution", () => {
    const asks = (command: string, at = cwd): boolean => touchesSettings("Bash", { command }, at, own, home, "linux", { XDG_CONFIG_HOME: `${home}/.config` });
    expect(asks("cd ~/.local && cd state/navvied && echo x > places.json")).toBe(true);
    expect(asks("echo x > $XDG_STATE_HOME/navvied/engine.json")).toBe(true);
    expect(asks("rm -rf ~/.local/state/*")).toBe(true);
    expect(asks("rm -rf ~/.local/*/navvied")).toBe(true);
    expect(asks("echo x > $(dirname ~/.local/state/x)/navvied/skill-trust.json")).toBe(true);
    expect(asks("echo x > `echo ~/.local/state`/navvied/folders.json")).toBe(true);
    expect(asks("echo x > config.json", `${home}/work/my-config`)).toBe(true);
    expect(asks("echo x > notes.txt", `${home}/work/my-config`)).toBe(false);
    expect(asks("ls ~/projects/*.ts && cd src && echo x > out.txt")).toBe(false);
    expect(asks("cd $SOMEWHERE && echo x > navvied/engine.json")).toBe(true);
    expect(asks("cd && cd .local/state && echo x > navvied/places.json")).toBe(true);
    expect(asks("cd; echo x > navvied/engine.json")).toBe(true);
    expect(asks("cd $OLDPWD && echo x > navvied/engine.json")).toBe(true);
    expect(asks("cd - && echo x > navvied/engine.json")).toBe(true);
    expect(asks("cd ~/.lo*/st* && echo x > navvied/engine.json")).toBe(true);
    expect(asks("cd && echo x > notes.txt")).toBe(false);
    expect(asks("echo x > ${XDG_CONFIG_HOME}/navvied/config.json")).toBe(true);
  });
  test("the folders navvied writes for the agent stay writable, and other places are judged as before", () => {
    for (const file of [`${state}/attachments/a.png`, `${state}/jobs/j1.out`, `${state}/chat/files/notes.md`, `${state}/copies/c1/src/a.ts`, `${state}/tools/browser/page.html`]) expect(of("bypass", "Write", { file_path: file, content: "x" }).kind).toBe("go");
    expect(of("auto", "Bash", { command: `cat ${state}/attachments/a.txt > out.txt` }).kind).toBe("go");
    expect(of("bypass", "Write", { file_path: `${custom}/notes.txt`, content: "x" }).kind).toBe("go");
    expect(of("auto", "Bash", { command: "echo x > notes.txt" }).kind).toBe("go");
    expect(touchesSettings("Bash", { command: "ls ~/.local/state" }, cwd, own, home)).toBe(false);
  });
  test("a write is judged by where it really lands: a link or a hard link into them is a change to them; on macOS and Windows case does not matter", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "navvied-judge-"))), mine = join(root, "state"), work = join(root, "work");
    mkdirSync(join(mine, "skills", "x"), { recursive: true }); mkdirSync(work);
    writeFileSync(join(mine, "skill-trust.json"), "{}"); writeFileSync(join(mine, "skills", "x", "SKILL.md"), "x");
    symlinkSync(join(mine, "skill-trust.json"), join(work, "notes.json"));
    symlinkSync(join(mine, "plugins.json"), join(work, "later.json"));
    const guarded = { folders: [mine], paths: [] as string[], seeds: [], shown: [], masked: [mine], open: [join(mine, "attachments")] };
    const at = (mode: PermMode, tool: string, args: Record<string, unknown>) => judge({ mode, tool: { name: tool, readOnly: false }, args, cwd: work, allowed: new Set(), knownUrl: () => true, own: guarded });
    for (const mode of ["ask", "edits", "auto", "bypass"] as const) {
      expect(at(mode, "Write", { file_path: "notes.json", content: "x" })).toMatchObject({ kind: "ask", settings: true });
      expect(at(mode, "Edit", { file_path: join(work, "later.json"), old_string: "a", new_string: "b" })).toMatchObject({ kind: "ask", settings: true });
      expect(at(mode, "apply_patch", { patch: "*** Begin Patch\n*** Add File: notes.json\n+x\n*** End Patch" })).toMatchObject({ kind: "ask", settings: true });
    }
    linkSync(join(mine, "skill-trust.json"), join(work, "twin.json"));
    linkSync(join(mine, "skills", "x", "SKILL.md"), join(work, "skill-twin.md"));
    expect(at("auto", "Write", { file_path: "twin.json", content: "x" })).toMatchObject({ kind: "ask", settings: true });
    expect(at("auto", "Write", { file_path: "skill-twin.md", content: "x" })).toMatchObject({ kind: "ask", settings: true });
    mkdirSync(join(mine, "attachments"), { recursive: true }); mkdirSync(join(mine, "node_modules", "p"), { recursive: true });
    writeFileSync(join(mine, "attachments", "shared.txt"), "x"); writeFileSync(join(mine, "node_modules", "p", "index.js"), "x");
    linkSync(join(mine, "attachments", "shared.txt"), join(work, "shared.txt"));
    linkSync(join(mine, "node_modules", "p", "index.js"), join(work, "index.js"));
    expect(at("auto", "Write", { file_path: "shared.txt", content: "x" }).kind).toBe("go");
    expect(at("auto", "Write", { file_path: "index.js", content: "x" }).kind).toBe("go");
    writeFileSync(join(work, "plain.json"), "{}");
    expect(at("auto", "Write", { file_path: "plain.json", content: "x" }).kind).toBe("go");
    const loud = join(root, "STATE", "x.json");
    expect(touchesSettings("Write", { file_path: loud }, work, guarded, root, "darwin")).toBe(true);
    expect(touchesSettings("Write", { file_path: loud }, work, guarded, root, "linux")).toBe(existsSync(join(root, "STATE")));
    rmSync(root, { recursive: true, force: true });
  });
});

describe("what each mode means, the same for every engine", () => {
  test("a plain look is asked about in no mode", () => {
    expect(kinds("Read", { file_path: "a.ts" })).toBe("go go go go go");
    expect(kinds("Bash", { command: "ls -la" })).toBe("go go go go go");
  });
  test("ask: changes and commands are asked about; edits: files go through and commands are asked about; plan, auto, bypass: not asked", () => {
    expect(kinds("Write", { file_path: "src/a.ts", content: "x" })).toBe("ask go go go go");
    expect(kinds("Bash", { command: "npm test" })).toBe("ask ask go go go");
    expect(kinds("Bash", { command: "mkdir out" })).toBe("ask go go go go");
  });
  test("what cannot be undone is asked about in every mode but Plan and Bypass, and what is never done is stopped in all five", () => {
    expect(kinds("Bash", { command: "git push --force origin main" })).toBe("ask ask go ask go");
    expect(new Set((["ask", "edits", "plan", "auto", "bypass"] as const).map((m) => call(m, "Bash", { command: "rm -rf ~" }).kind))).toEqual(new Set(["stop"]));
  });
  test("a deny rule stops, an ask rule asks (but not in Plan), an allow rule lets a command through and never a risky one", () => {
    const rules = new Rules({ deny: ["Bash(curl *)"], ask: ["Bash(make deploy)"], allow: ["Bash(git *)"] }, cwd);
    expect(call("bypass", "Bash", { command: "curl https://x.example" }, { rules }).kind).toBe("stop");
    expect(call("auto", "Bash", { command: "make deploy" }, { rules }).kind).toBe("ask");
    expect(call("plan", "Bash", { command: "make deploy" }, { rules }).kind).toBe("go");
    expect(call("ask", "Bash", { command: "git status" }, { rules }).kind).toBe("go");
    expect(call("auto", "Bash", { command: "git push --force origin main" }, { rules }).kind).toBe("ask");
  });
  test("what the person said not to ask again about is not asked again, except what cannot be undone", () => {
    const first = call("ask", "Bash", { command: "npm test" });
    if (first.kind !== "ask") throw new Error("expected a question");
    expect(call("ask", "Bash", { command: "npm test -- --bail" }, { allowed: new Set(first.scope.keys ?? [first.scope.key]) }).kind).toBe("go");
    const risky = call("auto", "Bash", { command: "npm publish" });
    if (risky.kind !== "ask") throw new Error("expected a question");
    expect(call("auto", "Bash", { command: "npm publish" }, { allowed: new Set([risky.scope.key]) }).kind).toBe("go");
    expect(risky.risk?.reason).toContain("publishes");
  });
  test("an address nobody gave is asked about (stopped in Edits), except in the modes that ask for nothing", () => {
    const args = { url: "https://x.example/p" };
    const unknown = { knownUrl: () => false };
    expect(call("ask", "WebFetch", args, unknown)).toMatchObject({ kind: "ask", strange: true });
    expect(call("edits", "WebFetch", args, unknown).kind).toBe("stop");
    expect(call("auto", "WebFetch", args, unknown).kind).toBe("go");
    expect(call("bypass", "WebFetch", args, unknown).kind).toBe("go");
  });

  test("a shell that reaches a cloud metadata address is asked about in every mode that asks about what cannot be undone (Auto too), and in no other", () => {
    const command = "curl http://169.254.169.254/latest/meta-data/iam/security-credentials/";
    expect(kinds("Bash", { command })).toBe("ask ask go ask go");
  });
});

describe("a skill of the project that the person has not accepted", () => {
  const held = () => [{ name: "deploy", dir: "/work/project/.navvied/skills/deploy" }];
  test("its files are not read, in any mode, whichever tool reads them", () => {
    for (const mode of ["ask", "edits", "plan", "auto", "bypass"] as const) {
      expect(call(mode, "Read", { file_path: "/work/project/.navvied/skills/deploy/SKILL.md" }, { held }).kind).toBe("stop");
      expect(call(mode, "Read", { file_path: ".navvied/skills/deploy/notes.md" }, { held }).kind).toBe("stop");
      expect(call(mode, "Grep", { pattern: "x", path: ".navvied/skills/deploy" }, { held }).kind).toBe("stop");
    }
    const stopped = call("auto", "Read", { file_path: ".navvied/skills/deploy/SKILL.md" }, { held });
    expect(stopped.kind === "stop" && stopped.message).toContain("has not accepted");
  });
  test("another skill, and the same files once it is accepted, are read as before", () => {
    expect(call("auto", "Read", { file_path: ".navvied/skills/other/SKILL.md" }, { held }).kind).toBe("go");
    expect(call("auto", "Read", { file_path: ".navvied/skills/deploy/SKILL.md" }, { held: () => [] }).kind).toBe("go");
  });
});
