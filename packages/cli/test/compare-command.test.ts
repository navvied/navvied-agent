import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { examplesOf, materialize } from "../../eval/src/builtin.ts";
import { startMock } from "../../eval/src/mock.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMPARE_KEY_ENV, COMPARING_ENV, commandCompare, comparisonFor, freeByOrigin, holdOf, billingOf, type CompareWay, type Comparing } from "../src/compare-command.ts";
import { includedModel, navviedCatalogOf } from "../src/account.ts";
import { personKeyOf } from "../src/create.ts";
import { loadConfig } from "../src/config.ts";
import { COMPARE_WAITS, heldFromComparing } from "../../engine/src/change-compare.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const CLI = join(import.meta.dir, "../src/main.ts");
const dirs: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-compare-command-")); dirs.push(d); return d; };
afterAll(hook("compare judge removes what it made", async () => removeTrees(dirs)), HOOK_MS);

const revision = { kind: "skill" as const, name: "release-notes", before: { "SKILL.md": "old words" }, after: { "SKILL.md": "new words", "extra/notes.txt": "n" } };
const program = (body: string): string[] => { const file = join(temp(), "compare.ts"); writeFileSync(file, `import { readFileSync, writeFileSync } from "node:fs";\nconst arg = (n: string): string => process.argv[process.argv.indexOf("--" + n) + 1]!;\n${body}\n`); return [process.execPath, file]; };
const judge = program;
const signal = (): AbortSignal => new AbortController().signal;
const running = (way: CompareWay): Comparing => { if ("held" in way) throw new Error(way.held); return way; };

describe("the person's own eval command judges a change", () => {
  test("it is given both versions as folders and its verdict is read", async () => {
    const run = program(`const said = [arg("kind"), arg("name"), readFileSync(arg("old") + "/SKILL.md", "utf8"), readFileSync(arg("new") + "/extra/notes.txt", "utf8")].join("|"); writeFileSync(arg("out"), JSON.stringify({ keep: "new", why: said, before: { solved: 1, total: 2 }, after: { solved: 2, total: 2 } }));`);
    expect(await commandCompare(run, process.env)(revision, signal())).toMatchObject({ keep: "new", why: "skill|release-notes|old words|n" });
  });
  test("a command that fails, or answers with something else, is an error with its last words", async () => {
    await expect(commandCompare(program(`console.error("no model here"); process.exit(2);`), process.env)(revision, signal())).rejects.toThrow("no model here");
    await expect(commandCompare(program(`writeFileSync(arg("out"), "{}");`), process.env)(revision, signal())).rejects.toThrow("no verdict");
  });
  test("it is handed none of this program's keys, only what was meant for it", async () => {
    const run = judge(`writeFileSync(arg("out"), JSON.stringify({ keep: "new", why: [process.env.PROBE_API_KEY, process.env.ADDED_API_KEY, process.env.PROBE_PLAIN].join(","), before: { solved: 0, total: 1 }, after: { solved: 1, total: 1 } }));`);
    const env = { ...process.env, PROBE_API_KEY: "probe-key-0123456789abcdef", PROBE_PLAIN: "probe-key-0123456789abcdef" };
    expect((await commandCompare(run, env, { ADDED_API_KEY: "meant" })(revision, signal())).why).toBe(",meant,");
  });
  test.skipIf(process.platform === "win32")("cancelling mid-run stops everything it started and removes every folder it made", async () => {
    const marks = temp(), stop = new AbortController();
    const waiting = commandCompare(program(`import { mkdtempSync, writeFileSync as put } from "node:fs";\nimport { tmpdir } from "node:os";\nconst made = mkdtempSync(tmpdir() + "/navvied-eval-home-");\nconst child = Bun.spawn(["sleep", "300"]);\nput(${JSON.stringify(join(marks, "pids"))}, [process.pid, child.pid, made].join("\\n"));\nawait Bun.sleep(300_000);`), process.env)(revision, stop.signal);
    const file = join(marks, "pids");
    while (!existsSync(file) || readFileSync(file, "utf8").split("\n").length < 3) await Bun.sleep(20);
    const [leader, grandchild, made] = readFileSync(file, "utf8").split("\n");
    stop.abort();
    await expect(waiting).rejects.toThrow("stopped");
    const alive = (pid: string): boolean => { try { process.kill(Number(pid), 0); return true; } catch { return false; } };
    expect([alive(leader!), alive(grandchild!)]).toEqual([false, false]);
    expect(existsSync(made!), "the comparison's scratch home is gone").toBe(false);
  }, 20_000);
  test.skipIf(process.platform === "win32")("a comparison cancelled while its run's engine works leaves no engine running", async () => {
    const examples = JSON.stringify([{ prompt: "Write 1 into OUT.txt.", expect: { file: "OUT.txt", equals: "1" } }]);
    const skill = { kind: "skill" as const, name: "notes", before: { "SKILL.md": "---\nname: notes\ndescription: d\n---\nold\n", "examples.json": examples }, after: { "SKILL.md": "---\nname: notes\ndescription: d\n---\nnew\n" } };
    const model = startMock(materialize(examplesOf(skill), join(temp(), "tasks"), [process.execPath, CLI]), "hang");
    const stop = new AbortController(), shared = process.env.TMPDIR, own = temp();
    process.env.TMPDIR = own;
    try {
      const waiting = commandCompare([process.execPath, CLI, "compare-versions", "--upstream", model.url, "--upstream-model", "scripted", "--upstream-window", "16000"], process.env)(skill, stop.signal);
      let engine: number | undefined;
      while (engine === undefined) {
        for (const file of new Bun.Glob("navvied-compare-*/temp/*/**/engine.json").scanSync({ cwd: own, absolute: true, dot: true })) engine = (JSON.parse(readFileSync(file, "utf8")) as { pid: number }).pid;
        await Bun.sleep(50);
      }
      stop.abort();
      await expect(waiting).rejects.toThrow("stopped");
      expect(() => process.kill(engine!, 0), "the run's engine is gone").toThrow();
    } finally { if (shared === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = shared; model.stop(); }
  }, 60_000);
  test("it is stopped when it outlasts the time its runs are given", async () => {
    await expect(commandCompare(program(`await Bun.sleep(60_000);`), process.env, {}, () => 300)(revision, signal())).rejects.toThrow("took longer");
  }, 20_000);
});

describe("the configuration names the command", () => {
  const load = (skills: unknown) => { const file = join(temp(), "config.json"); writeFileSync(file, JSON.stringify({ models: {}, skills })); return loadConfig(file, {}); };
  test("a list of words is kept", () => {
    const got = load({ compare: ["bun", "eval.ts", "compare"] });
    expect(got.ok && got.value?.skills?.compare).toEqual(["bun", "eval.ts", "compare"]);
  });
  test("false is kept: it turns the comparison off", () => {
    const got = load({ compare: false });
    expect(got.ok && got.value?.skills?.compare).toBe(false);
  });
  test("a command marked free is kept as free; a bare list is not known to be free", () => {
    const got = load({ compare: { command: ["bun", "eval.ts"], free: true } });
    expect(got.ok && got.value?.skills?.compare).toEqual({ command: ["bun", "eval.ts"], free: true });
    expect(comparisonFor(["bun", "eval.ts"], undefined, {}, [])).toEqual({ command: ["bun", "eval.ts"], env: {}, free: false, custom: true });
    expect(holdOf(comparisonFor(["bun", "eval.ts"], undefined, {}, [])), "its ask quotes no built-in numbers").toEqual({ asks: true, custom: true });
    expect(heldFromComparing(async () => ({ keep: "new", why: "", before: { solved: 0, total: 1 }, after: { solved: 1, total: 1 } }), { asks: true, custom: true }, { kind: "lesson", before: {}, after: {} })).toBe(COMPARE_WAITS.custom);
    expect(comparisonFor({ command: ["bun", "eval.ts"], free: true }, undefined, {}, [])).toEqual({ command: ["bun", "eval.ts"], env: {}, free: true, custom: true });
  });
  test("anything else is refused", () => {
    for (const compare of ["bun eval.ts", [], [1], true, { command: [] }, { command: ["x"], free: "yes" }, { command: ["x"], other: 1 }]) expect(load({ compare }).ok).toBe(false);
  });
});

describe("a change compares by itself only on a brain proven free by where it came from; anything else waits for the person", () => {
  const near = { baseUrl: "http://127.0.0.1:11434/v1", model: "small:4b", window: 16_000, free: true };
  const self = ["/opt/navvied"];
  const origin = { sandboxed: false, hostedSession: false, included: false, startedByNavvied: false, baseUrl: "http://127.0.0.1:8080/v1", key: false, personKey: false, proxied: false };
  test("the program compares on that model's own address, with its key kept off the command line", () => {
    expect(comparisonFor(undefined, near, {}, self)).toEqual({ command: ["/opt/navvied", "compare-versions", "--upstream", near.baseUrl, "--upstream-model", "small:4b", "--upstream-window", "16000"], env: {}, free: true });
    const keyed = running(comparisonFor(undefined, { ...near, api: "ollama", key: "secret-1" }, {}, self));
    expect(keyed.command).toContain("ollama");
    expect(keyed.env).toEqual({ [COMPARE_KEY_ENV]: "secret-1" });
    expect(keyed.command.join(" ")).not.toContain("secret-1");
  });
  test("free: a model navvied started itself on this computer with no key, the model included with navvied, a navvied cloud session (sandboxed, with the marker its launcher sets, no key of the person's)", () => {
    expect(freeByOrigin({ ...origin, startedByNavvied: true })).toBe(true);
    expect(freeByOrigin({ ...origin, included: true, key: true, baseUrl: "https://navvied.com/v1" })).toBe(true);
    expect(freeByOrigin({ ...origin, sandboxed: true, hostedSession: true, key: true, baseUrl: "http://127.0.0.1:4000/v1" }), "the session's own gateway token is not the person's key").toBe(true);
  });
  test("not free: an address alone, any key, any proxy, a model navvied started but reached far away, or anything unknown", () => {
    expect(freeByOrigin(origin), "a model on this computer navvied did not start (it may forward to a paid service)").toBe(false);
    expect(freeByOrigin({ ...origin, startedByNavvied: true, key: true })).toBe(false);
    expect(freeByOrigin({ ...origin, startedByNavvied: true, proxied: true })).toBe(false);
    expect(freeByOrigin({ ...origin, startedByNavvied: true, baseUrl: "https://models.example.test/v1" })).toBe(false);
    expect(freeByOrigin({ ...origin, startedByNavvied: true, baseUrl: "not an address" })).toBe(false);
    expect(freeByOrigin({ ...origin, baseUrl: "http://127.0.0.1:4000/v1" }), "the cloud session's model address is no proof").toBe(false);
    expect(freeByOrigin({ ...origin, sandboxed: true, baseUrl: "http://127.0.0.1:4000/v1" }), "--sandboxed without the marker the cloud session launcher sets").toBe(false);
    expect(freeByOrigin({ ...origin, sandboxed: true, hostedSession: true, key: true, personKey: true }), "a sandboxed run with the person's own key").toBe(false);
  });
  test("a key of the person's is any key not the cloud session's own gateway token: inline, from an environment variable, a credential, a sign-in, a provider, a cloud credential file, an auth header, a saved endpoint's key or NAVVIED_API_KEY", () => {
    expect(personKeyOf({ apiKey: "session-token" }, "session-token", {}), "the session's gateway token, written by the server beside its web proxy").toBe(false);
    expect(personKeyOf({ apiKey: "sk-mine" }, "session-token", {})).toBe(true);
    expect(personKeyOf({ apiKey: "sk-mine" }, undefined, {})).toBe(true);
    expect(personKeyOf({ apiKeyEnv: "MY_MODEL_KEY" }, undefined, {})).toBe(true);
    expect(personKeyOf({}, undefined, { NAVVIED_API_KEY: "k" })).toBe(true);
    expect(personKeyOf({ provider: "p" }, undefined, {})).toBe(true);
    expect(personKeyOf({ adc: { file: "f", tokenUri: "u", scope: "s" } }, undefined, {})).toBe(true);
    expect(personKeyOf({ headers: { Authorization: "Bearer x" } }, undefined, {})).toBe(true);
    expect(personKeyOf({ headers: { "x-api-key": "x" } }, undefined, {})).toBe(true);
    for (const name of ["X-Auth-Token", "x-service-key", "X-Session-Id", "Cookie", "X-Client-Secret", "Gateway-Token"]) expect(personKeyOf({ headers: { [name]: "x" } }, undefined, {}), name).toBe(true);
    expect(personKeyOf({ headers: { "x-title": "navvied" } }, undefined, {}), "a header that is no key").toBe(false);
    expect(personKeyOf({ endpoint: "mine" }, undefined, {}, { key: "k" })).toBe(true);
    expect(personKeyOf({}, undefined, {})).toBe(false);
  });
  test("what waits says why; a brain that may cost money asks", () => {
    expect(holdOf(comparisonFor(undefined, near, {}, self))).toBeUndefined();
    expect(holdOf(comparisonFor(undefined, { ...near, free: false }, {}, self))).toEqual({ asks: true });
    expect(comparisonFor(undefined, { ...near, baseUrl: "" }, {}, self)).toEqual({ held: COMPARE_WAITS.none });
    expect(comparisonFor(undefined, undefined, {}, self)).toEqual({ held: COMPARE_WAITS.none });
    expect(holdOf(comparisonFor(undefined, "program", {}, self))).toEqual({ reason: COMPARE_WAITS.program });
  });
  test("a model is included with navvied only when it is one of navvied's own entries and is reached at navvied or the account's server", () => {
    expect(includedModel("navvied-free-small", "https://navvied.com/v1", undefined)).toBe(true);
    expect(includedModel("navvied-large", "https://dev.example.test/v1", "https://dev.example.test")).toBe(true);
    expect(includedModel("navvied-mine", "https://models.example.test/v1", undefined)).toBe(false);
    expect(includedModel("mine", "https://navvied.com/v1", undefined)).toBe(false);
  });
  test("false turns it off, and a comparison never starts another", () => {
    expect(comparisonFor(false, near, {}, self)).toEqual({ held: COMPARE_WAITS.off });
    expect(comparisonFor(undefined, near, { [COMPARING_ENV]: "1" }, self)).toEqual({ held: COMPARE_WAITS.nested });
    expect(comparisonFor(["mine"], near, { [COMPARING_ENV]: "1" }, self)).toEqual({ held: COMPARE_WAITS.nested });
  });
  test("the command it starts is told it is a comparison", async () => {
    const run = judge(`writeFileSync(arg("out"), JSON.stringify({ keep: "new", why: process.env.${COMPARING_ENV}, before: { solved: 0, total: 1 }, after: { solved: 1, total: 1 } }));`);
    expect((await commandCompare(run, process.env)(revision, signal())).why).toBe("1");
  });
});

describe("what a model costs the person decides how an empty answer is asked again", () => {
  const base = { sandboxed: false, hostedSession: false, included: false, startedByNavvied: false, key: false, personKey: false, proxied: false };
  const plan = { signIn: false, freeCatalog: false };
  test("metered (paid per token): the person's own key anywhere, a cloud credential file (Vertex), a local proxy holding a key, and anything not proven free", () => {
    expect(billingOf({ ...base, key: true, personKey: true, baseUrl: "https://api.example.test/v1" }, plan)).toBe("metered");
    expect(billingOf({ ...base, key: true, personKey: true, baseUrl: "https://aiplatform.googleapis.com/v1" }, plan), "adc is billed per token, it is not a subscription").toBe("metered");
    expect(billingOf({ ...base, key: true, personKey: true, proxied: true, baseUrl: "http://127.0.0.1:4000/v1" }, plan)).toBe("metered");
    expect(billingOf({ ...base, key: true, personKey: true, baseUrl: "http://127.0.0.1:4000/v1" }, plan), "a key on this computer may be forwarded to a paid service").toBe("metered");
    expect(billingOf({ ...base, baseUrl: "http://127.0.0.1:11434" }, plan), "a model navvied did not start is not proven free").toBe("metered");
  });
  test("capped (navvied serves it and counts it toward the person's limits): navvied's included and free models, a cloud session", () => {
    expect(billingOf({ ...base, included: true, key: true, personKey: true, baseUrl: "https://navvied.com/v1" }, plan)).toBe("capped");
    expect(billingOf({ ...base, key: true, personKey: true, baseUrl: "https://navvied.com/v1" }, { ...plan, freeCatalog: true })).toBe("capped");
    expect(billingOf({ ...base, sandboxed: true, hostedSession: true, key: true, baseUrl: "http://127.0.0.1:4000/v1" }, plan)).toBe("capped");
  });
  test("free: a model navvied started on this computer, a subscription sign-in", () => {
    expect(billingOf({ ...base, startedByNavvied: true, baseUrl: "http://127.0.0.1:8080/v1" }, plan)).toBe("free");
    expect(billingOf({ ...base, key: true, personKey: true, baseUrl: "https://api.example.test/v1" }, { ...plan, signIn: true })).toBe("free");
  });
  test("a model counts as navvied's free catalogue for what it costs only at navvied's own address", () => {
    expect(navviedCatalogOf("navvied-free-sage", { baseUrl: "https://navvied.com/v1", model: "sage" }, undefined)).toBe("sage");
    expect(navviedCatalogOf("navvied-free-sage", { baseUrl: "https://paid.example.test/v1", model: "sage" }, undefined)).toBeUndefined();
    expect(navviedCatalogOf("mine", { baseUrl: "https://paid.example.test/v1", model: "x", catalog: "sage" }, undefined)).toBeUndefined();
    expect(navviedCatalogOf("mine", { baseUrl: "https://staging.example.test/v1", model: "x", catalog: "sage" }, "https://staging.example.test")).toBe("sage");
  });
});
