import { afterAll, describe, expect, test } from "bun:test";
import { gitEnv } from "../src/git-env.ts";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOOK_MS, ScriptedProvider, cleanupAll, prompt, rig, until, wait } from "./helpers.ts";
import { parseAgent, sandboxAbility, type ModelSwitch } from "../src/index.ts";
import { isolate } from "../src/worktree.ts";
import { pinRepository } from "../src/repository.ts";
import type { ModelRequest } from "../src/types.ts";

afterAll(cleanupAll, HOOK_MS);

const isMain = (req: ModelRequest): boolean => req.tools.some((t) => t.name === "Agent");
const tools = (req: ModelRequest): string[] => req.messages.filter((m) => m.role === "tool").map((m) => String(m.content));

const MOST_HELPER_WAKES = 12;
const MEMORY_BOUND = 256 * 1024 * 1024;

describe("background helpers", () => {
  test("the call returns at once, and the result comes back as a message when the helper ends", async () => {
    const r = rig((req) => {
      if (!isMain(req)) return { text: "found: it is in src/a.ts line 3", delayMs: 60 };
      if (req.messages.at(-1)?.role === "user" && String(req.messages.at(-1)!.content).startsWith("[Helper helper1 finished")) return { text: "so it is in src/a.ts" };
      return tools(req).length ? { text: "working on the rest meanwhile" } : { calls: [{ name: "Agent", args: { description: "find it", prompt: "where is it?", background: true } }] };
    });
    await r.turn(prompt("find it while I wait"));
    expect(tools(r.provider.requests.at(-1)!)[0]).toStartWith("Helper helper1 started in the background");
    await until(() => r.of("notice").some((n) => n.msg.startsWith("A helper finished")));
    await r.engine.idle();
    await until(() => r.text().includes("so it is in src/a.ts"));
    const message = r.provider.requests.at(-1)!.messages.at(-1)!;
    expect(message.role).toBe("user");
    expect(String(message.content)).toStartWith("[Helper helper1 finished: find it]\n");
    expect(String(message.content)).toContain("it is in src/a.ts line 3");
    r.cleanup();
  });

  test("a result that arrives while the agent is working joins that turn instead of starting another", async () => {
    let helperDone = false;
    const r = rig((req) => {
      if (!isMain(req)) { helperDone = true; return { text: "the answer" }; }
      if (!tools(req).length) return { calls: [{ name: "Agent", args: { prompt: "look", background: true } }] };
      if (!helperDone) return { calls: [{ name: "Glob", args: { pattern: "*" } }], delayMs: 20 };
      return { text: "done" };
    });
    await r.turn(prompt("go"));
    await until(() => r.provider.requests.some((q) => q.messages.some((m) => m.role === "user" && String(m.content).includes("the answer"))));
    expect(r.of("done").length).toBeGreaterThanOrEqual(1);
    r.cleanup();
  });

  test("stopping the job by its id ends the helper", async () => {
    const r = rig((req) => (isMain(req) ? (tools(req).length ? { text: "ok" } : { calls: [{ name: "Agent", args: { prompt: "slow", background: true } }] }) : { text: "late", delayMs: 5000 }));
    r.send(prompt("go"));
    await until(() => r.provider.requests.some((q) => !isMain(q)));
    r.send({ cmd: "job.stop", id: "helper1" });
    await until(() => r.of("notice").some((n) => n.msg.startsWith("A helper finished")));
    r.cleanup();
  });

  test("every helper asked for works at once, in the background as in the foreground", async () => {
    const r = rig((req) => (isMain(req)
      ? (tools(req).length ? { text: "ok" } : { calls: Array.from({ length: 10 }, (_, n) => ({ name: "Agent", args: { prompt: `task ${n}`, background: true } })) })
      : { text: "late", delayMs: 300 }));
    await r.turn(prompt("go"));
    expect(tools(r.provider.requests.at(-1)!).filter((g) => g.startsWith("Helper helper"))).toHaveLength(10);
    r.cleanup();
    const fg = rig((req) => (isMain(req) ? (tools(req).length ? { text: "ok" } : { calls: Array.from({ length: 10 }, (_, n) => ({ name: "Agent", args: { prompt: `task ${n}` } })) }) : { text: "x", delayMs: 150 }));
    fg.send(prompt("go"));
    await until(() => fg.provider.requests.filter((q) => !isMain(q)).length === 10);
    await fg.engine.idle();
    fg.cleanup();
  });
});

describe("a helper's limits", () => {
  test("a helper has the tools the conversation has, writing included, except asking and starting helpers", async () => {
    const offered: string[][] = [];
    const r = rig((req) => { if (isMain(req)) return tools(req).length ? { text: "ok" } : { calls: [{ name: "Agent", args: { prompt: "fix it" } }] }; offered.push(req.tools.map((t) => t.name)); return { text: "x" }; });
    await r.turn(prompt("go", { mode: "auto" }));
    expect(offered[0]).toEqual(expect.arrayContaining(["Write", "Edit", "Bash"]));
    expect(offered[0]).not.toContain("Agent");
    r.cleanup();
  });

  test("it is told how to answer: what it found, with paths", async () => {
    const seen: string[] = [];
    const r = rig((req) => { if (isMain(req)) return tools(req).length ? { text: "ok" } : { calls: [{ name: "Agent", args: { prompt: "look" } }] }; seen.push(req.system); return { text: "x" }; });
    await r.turn(prompt("go"));
    expect(seen[0]).toContain("Answer with what you found, with file paths and line numbers.");
    r.cleanup();
  });
});

const writer = { name: "writer", description: "writes files", tools: ["Write", "Bash"], prompt: "You write files." };

describe("helpers that need the person", () => {
  const asksToReset = (req: ModelRequest) => (isMain(req)
    ? (tools(req).length ? { text: `end: ${tools(req)[0]}` } : { calls: [{ name: "Agent", args: { prompt: "reset", agent: "writer" } }] })
    : (tools(req).length ? { text: `helper saw: ${tools(req)[0]}` } : { calls: [{ name: "Bash", args: { command: "git reset --hard" } }] }));

  test("it asks the person through the engine that started it, naming the helper's step", async () => {
    const r = rig(asksToReset, { agents: [writer] });
    r.send(prompt("go", { mode: "auto" }));
    await until(() => r.of("approval").length === 1);
    const a = r.of("approval")[0]!;
    expect(a.title).toStartWith("A helper asks:");
    const agentCall = r.of("tool").find((e) => e.name === "Agent")!.id;
    expect(a.tool).toStartWith(`${agentCall}.`);
    r.send({ cmd: "approve", id: a.id, optionId: "deny" });
    await r.engine.idle();
    expect(tools(r.provider.requests.at(-1)!)[0]).toContain("helper saw: The user denied this action.");
    r.cleanup();
  });

  test("with nobody to ask it is blocked, with the reason", async () => {
    const r = rig(asksToReset, { agents: [writer], noQuestions: true });
    await r.turn(prompt("go", { mode: "auto" }));
    expect(r.of("approval")).toHaveLength(0);
    expect(tools(r.provider.requests.at(-1)!)[0]).toContain("Blocked: this needs the person's say-so");
    r.cleanup();
  });

  test("a helper that changes files may work in the background in the same folder", async () => {
    const r = rig((req) => (isMain(req) ? (tools(req).length ? { text: "ok" } : { calls: [{ name: "Agent", args: { prompt: "x", agent: "writer", background: true } }] }) : { text: "x" }), { agents: [writer] });
    await r.turn(prompt("go", { mode: "auto" }));
    expect(tools(r.provider.requests.at(-1)!)[0]).toStartWith("Helper helper");
    r.cleanup();
  });
});

describe("a helper in a copy of the project", () => {
  const repo = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "navvied-iso-"));
    const git = (...a: string[]): void => { execFileSync("git", a, { cwd: dir, env: gitEnv(), stdio: "ignore" }); };
    git("init", "-q"); git("config", "user.email", "t@example.com"); git("config", "user.name", "t");
    writeFileSync(join(dir, "a.txt"), "one\n"); git("add", "."); git("commit", "-qm", "first");
    return dir;
  };
  const isolated = { ...writer, tools: ["Write"], isolation: "worktree" as const };

  test("a project reached through a link (macOS temporary folders, Windows short names) still gets its copy in the same place", async () => {
    const dir = repo();
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "s.txt"), "x\n");
    execFileSync("git", ["add", "."], { cwd: dir, env: gitEnv() }); execFileSync("git", ["commit", "-qm", "sub"], { cwd: dir, env: gitEnv() });
    const link = join(mkdtempSync(join(tmpdir(), "navvied-link-")), "project");
    symlinkSync(dir, link, "dir");
    const copy = await isolate(pinRepository(join(link, "sub")), join(link, "sub"));
    if ("error" in copy) throw new Error(copy.error);
    expect(copy.dir.endsWith("sub")).toBe(true);
    expect(statSync(join(copy.dir, "..", ".git")).isFile()).toBe(true);
    expect(existsSync(join(copy.dir, "s.txt"))).toBe(true);
    await copy.finish();
  });

  test.if(process.platform === "linux" && sandboxAbility().how === "bubblewrap")("a helper in a copy runs under the same sandbox rule as its parent: it commits in its copy, and the project's git settings stay read-only", async () => {
    const dir = repo(), settings = readFileSync(join(dir, ".git", "config"), "utf8");
    const command = `echo '[core]' >> "$(git rev-parse --git-common-dir)/con""fig"; echo b > b.txt && git add b.txt && git commit -qm helper-commit && touch left.txt && echo committed`;
    const r = rig((req) => (isMain(req)
      ? (tools(req).length ? { text: "ok" } : { calls: [{ name: "Agent", args: { prompt: "commit", agent: "committer" } }] })
      : (tools(req).length ? { text: "done" } : { calls: [{ name: "Bash", args: { command } }] })), { agents: [{ ...writer, name: "committer", tools: ["Bash"], isolation: "worktree" as const }], cwd: dir, repository: pinRepository(dir)!, confinement: { repositories: () => [pinRepository(dir)!] }, noQuestions: true });
    await r.turn(prompt("go", { mode: "auto" }));
    const where = /worked in a copy of the project at (\S+)/.exec(tools(r.provider.requests.at(-1)!)[0]!)?.[1];
    expect(where).toBeDefined();
    expect(execFileSync("git", ["log", "-1", "--format=%s"], { cwd: where!, env: gitEnv() }).toString().trim()).toBe("helper-commit");
    expect(readFileSync(join(dir, ".git", "config"), "utf8")).toBe(settings);
    execFileSync("git", ["worktree", "remove", "--force", where!], { cwd: dir, env: gitEnv() });
    r.cleanup();
  }, 20_000);

  test("its changes land in the copy, which is kept and named; the project is untouched", async () => {
    const dir = repo();
    const r = rig((req) => (isMain(req)
      ? (tools(req).length ? { text: "ok" } : { calls: [{ name: "Agent", args: { prompt: "write", agent: "writer" } }] })
      : (tools(req).length ? { text: "wrote it" } : { calls: [{ name: "Write", args: { file_path: "made.txt", content: "hello\n" } }] })), { agents: [isolated], cwd: dir, repository: pinRepository(dir)! });
    await r.turn(prompt("go", { mode: "auto" }));
    const out = tools(r.provider.requests.at(-1)!)[0]!;
    const where = /worked in a copy of the project at (\S+)/.exec(out)?.[1];
    expect(where).toBeDefined();
    expect(readFileSync(join(where!, "made.txt"), "utf8")).toBe("hello\n");
    expect(existsSync(join(dir, "made.txt"))).toBe(false);
    execFileSync("git", ["worktree", "remove", "--force", where!], { cwd: dir, env: gitEnv() });
    r.cleanup();
  });

  test("a copy nothing changed in is removed, and nothing is left in the project's list of worktrees", async () => {
    const dir = repo();
    const r = rig((req) => (isMain(req) ? (tools(req).length ? { text: "ok" } : { calls: [{ name: "Agent", args: { prompt: "look", agent: "writer" } }] }) : { text: "nothing to change" }), { agents: [isolated], cwd: dir, repository: pinRepository(dir)! });
    await r.turn(prompt("go", { mode: "auto" }));
    expect(tools(r.provider.requests.at(-1)!)[0]).toBe("nothing to change");
    expect(execFileSync("git", ["worktree", "list"], { cwd: dir, env: gitEnv() }).toString().trim().split("\n")).toHaveLength(1);
    r.cleanup();
  });

  test("a folder that is not a git project is told, and the helper does not start", async () => {
    const r = rig((req) => (isMain(req) ? (tools(req).length ? { text: "ok" } : { calls: [{ name: "Agent", args: { prompt: "x", agent: "writer" } }] }) : { text: "should not run" }), { agents: [isolated] });
    await r.turn(prompt("go", { mode: "auto" }));
    expect(tools(r.provider.requests.at(-1)!)[0]).toStartWith("Error: this folder is not a git project");
    expect(r.provider.requests.filter((q) => !isMain(q))).toHaveLength(0);
    r.cleanup();
  });
});

describe("a helper's own model and effort", () => {
  test("a helper defined with a model and an effort runs on that model at that effort; the conversation keeps its own", async () => {
    const quick = new ScriptedProvider(() => ({ text: "the quick model looked" }));
    const switcher: ModelSwitch = {
      models: [{ id: "main", name: "Main" }, { id: "quick", name: "Quick" }], current: "main", efforts: ["low", "high"],
      use: (id) => (id === "quick" ? { provider: quick, window: 100_000, efforts: ["low", "high"] } : { error: `There is no model "${id}".` }),
    };
    const scout = { name: "scout", description: "looks around", model: "quick", effort: "low" as const, prompt: "You look around." };
    const r = rig((req) => (tools(req).length ? { text: `end: ${tools(req)[0]}` } : { calls: [{ name: "Agent", args: { prompt: "look", agent: "scout" } }] }), { agents: [scout], switcher });
    await r.turn(prompt("go"));
    expect(quick.requests.map((q) => q.effort)).toEqual(["low"]);
    expect(r.provider.requests.every((q) => q.effort === undefined)).toBe(true);
    expect(tools(r.provider.requests.at(-1)!)[0]).toContain("the quick model looked");
    r.cleanup();
  });

  test("model and effort are read from a helper's definition", () => {
    expect(parseAgent("---\ndescription: d\nmodel: quick\neffort: high\n---\nDo.", "s.md")).toMatchObject({ model: "quick", effort: "high" });
    expect(parseAgent("---\ndescription: d\neffort: loud\n---\nDo.", "s.md")).not.toHaveProperty("effort");
  });
});

describe("a background helper that ends at once", () => {
  test("its answers carry the conversation on by itself only a bounded number of times; after that the answers wait, the person is told, and after the person's next message they come as turns of their own", async () => {
    const before = process.memoryUsage().rss;
    const r = rig((req) => (req.tools.some((t) => t.name === "Agent") && req.messages.at(-1)?.role !== "tool" && !JSON.stringify(req.messages.at(-1)).includes("now stop") ? { calls: [{ name: "Agent", args: { description: "again", prompt: "go", agent: "isolated", background: true } }] } : { text: "ok" }), { agents: [{ name: "isolated", description: "x", prompt: "x", tools: ["Write"], isolation: "worktree" }], mode: "auto" } as never);
    try {
      r.send(prompt("start", { mode: "auto" }));
      await until(() => r.of("notice").some((e) => e.msg.startsWith("Paused after")));
      await r.engine.idle();
      const started = (): number => r.provider.requests.filter((q) => q.messages.at(-1)?.role === "tool").length;
      const count = started();
      expect(count).toBeLessThanOrEqual(MOST_HELPER_WAKES + 1);
      expect(r.of("notice").find((e) => e.msg.startsWith("Paused after"))!.msg).toBe(`Paused after ${MOST_HELPER_WAKES} automatic turns. One answer waits.`);
      r.send(prompt("now stop", { mode: "auto" }));
      await r.engine.idle();
      expect(r.provider.requests.some((q) => JSON.stringify(q.messages.at(-1)).includes("[Helper") && !JSON.stringify(q.messages.at(-1)).includes("now stop"))).toBe(true);
      expect(JSON.stringify(r.provider.requests.find((q) => JSON.stringify(q.messages.at(-1)).includes("now stop"))!.messages.at(-1))).not.toContain("[Helper");
      expect(process.memoryUsage().rss - before).toBeLessThan(MEMORY_BOUND);
    } finally { r.cleanup(); }
  }, 20_000);
});
