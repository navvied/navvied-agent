import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { TeamBook, memoryText, noteItems } from "@navvied/engine";
import { accountMemoryRows, memoryPathsFor, ownedPlaces } from "../src/memory-ui.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-memui-")); dirs.push(d); return d; };
afterAll(hook("memory-ui removes what it made", async () => { await removeTrees(dirs); }), HOOK_MS);

describe("the memory screen", () => {
  test("notes for every project and for this computer sit next to the configuration, notes for a project in its own .navvied folder, its notes for this computer only in .navvied/local", () => {
    expect(memoryPathsFor("/work/shop", "/home/ana/.config/navvied")).toEqual({ user: join("/home/ana/.config/navvied", "memory.md"), computer: join("/home/ana/.config/navvied", "computer-memory.md"), project: join(resolve("/work/shop"), ".navvied", "memory.md"), local: join(resolve("/work/shop"), ".navvied", "local", "memory.md") });
  });
  test("a conversation has its own place beside its profile; the team's place is the team's memory.md, only for a member of a team; an id that is not a plain name gets no place", () => {
    const conf = temp(), cwd = temp();
    const agents = join(conf, "agents"), teams = new TeamBook(join(conf, "teams"));
    expect(memoryPathsFor(cwd, conf, "c-1")).toMatchObject({ conversation: join(agents, "c-1", "memory.md") });
    expect(memoryPathsFor(cwd, conf, "c-1").team).toBeUndefined();
    teams.join("core", "c-2", false);
    expect(memoryPathsFor(cwd, conf, "c-2")).toMatchObject({ conversation: join(agents, "c-2", "memory.md"), team: join(conf, "teams", "core", "memory.md") });
    teams.leave("c-2");
    expect(memoryPathsFor(cwd, conf, "c-2").team).toBeUndefined();
    expect(memoryPathsFor(cwd, conf, "../x").conversation).toBeUndefined();
    expect(memoryPathsFor(cwd, conf, "a".repeat(80)).conversation).toBe(join(agents, "a".repeat(80), "memory.md"));
    expect(memoryPathsFor(cwd, conf, "a".repeat(81)).conversation).toBeUndefined();
  });
  test("started in the home folder there is no project place", () => {
    const home = temp(), conf = temp(), was = process.env.HOME;
    process.env.HOME = home;
    try {
      const paths = memoryPathsFor(home, conf);
      expect([paths.project, paths.local, paths.folders]).toEqual([undefined, undefined, undefined]);
      expect(paths.user).toBe(join(conf, "memory.md"));
      expect(memoryPathsFor(join(home, "work"), conf).project).toBe(join(home, "work", ".navvied", "memory.md"));
    } finally { process.env.HOME = was; }
  });
  test("from a subfolder, the project's notes are the project root's", () => {
    const root = temp(), conf = temp(), cwd = join(root, "packages", "api");
    mkdirSync(join(root, ".git")); mkdirSync(cwd, { recursive: true });
    const paths = memoryPathsFor(cwd, conf);
    expect([paths.project, paths.local]).toEqual([join(root, ".navvied", "memory.md"), join(root, ".navvied", "local", "memory.md")]);
  });
  test("started from a subfolder, the notes in its .navvied folders and those between it and the root are in reach as folder notes from the first turn and listed under their folder, files untouched; new project notes go to the root", () => {
    const root = temp(), conf = temp(), mid = join(root, "packages"), cwd = join(mid, "api");
    mkdirSync(join(root, ".git")); mkdirSync(join(cwd, ".navvied", "local"), { recursive: true }); mkdirSync(join(mid, ".navvied"), { recursive: true });
    const notes = { [join(cwd, ".navvied", "memory.md")]: "# x\n\n## Server port\n- kind: note\n- status: active\n- id: old001\n\nThe server listens on port 8080.\n", [join(cwd, ".navvied", "local", "memory.md")]: "# x\n\n## Local db\n- kind: note\n- status: active\n- id: old002\n\nThe local database is in tmp/dev.db.\n", [join(mid, ".navvied", "memory.md")]: "# x\n\n## Packages\n- kind: note\n- status: active\n- id: old003\n\nEvery package builds with tsc.\n" };
    for (const [file, text] of Object.entries(notes)) writeFileSync(file, text);
    const paths = memoryPathsFor(cwd, conf);
    const told = memoryText(paths, "which port does the server listen on, where is the local database, how do packages build") ?? "";
    for (const said of ["The server listens on port 8080.", "The local database is in tmp/dev.db.", "Every package builds with tsc."]) expect(told).toContain(said);
    const places = [...ownedPlaces(cwd, conf)].filter((p) => p.scope === "folder");
    expect(places.map((p) => [p.label, noteItems(p.paths, "folder").map((n) => n.id).sort()])).toEqual([["packages/api", ["old001", "old002"]], ["packages", ["old003"]]]);
    for (const [file, text] of Object.entries(notes)) expect(readFileSync(file, "utf8")).toBe(text);
    expect(paths.project).toBe(join(root, ".navvied", "memory.md"));
  });
});

describe("memory on all your computers, in the terminal as on the page", () => {
  test("a cloud session that asks is a row with its code, and picking it unlocks that session through the page's command", () => {
    const rows = accountMemoryRows({ ev: "memory.account", state: "on", records: 3, cloud: [{ id: "ask1", code: "K7QD-93XA" }] });
    expect(rows.at(-1)).toEqual({ label: "A cloud session asks for them", hint: "Code: K7QD-93XA. Check it matches the code in that session.", cmd: { cmd: "memory.account.unlock", id: "ask1", code: "K7QD-93XA" } });
    expect(rows.map((r) => r.label), "no computer asks to be allowed: every computer of the account holds the key by itself").toEqual(["Shared on all your computers", "A cloud session asks for them"]);
  });
  test("when no computer that held the key is left, the only way on is a row the person picks, with what it costs", () => {
    expect(accountMemoryRows({ ev: "memory.account", state: "lost" })).toEqual([
      { label: "None of the computers that could read your shared notes is on your account now." },
      { label: "Start new shared notes on this computer", hint: "Notes shared before cannot be read here.", cmd: { cmd: "memory.account.restart" } },
    ]);
    expect(accountMemoryRows({ ev: "memory.account", state: "paused" })).toEqual([{ label: "Notes for you are not in step with your other computers yet." }]);
  });
  test("a computer that does not hold the key yet says it waits for another of the person's computers, with nothing to press", () => {
    expect(accountMemoryRows({ ev: "memory.account", state: "waiting" })).toEqual([{ label: "Waiting for another of your computers to come online." }]);
  });
  test("a cloud session that is still locked says where to unlock it, with its own code", () => {
    expect(accountMemoryRows({ ev: "memory.account", state: "locked", code: "K7QD-93XA" })).toEqual([{ label: "Unlock them on one of your computers.", hint: "This session's code: K7QD-93XA" }]);
  });
});
