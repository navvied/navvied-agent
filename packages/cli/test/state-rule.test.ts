import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHub, type HubOptions } from "../src/commands/hub.ts";
import { ArtifactBook } from "../src/artifacts.ts";
import { DeviceStore } from "../src/devices.ts";
import { DraftStore } from "../src/drafts.ts";
import { FolderBook } from "../src/folders.ts";
import { installedModels, removeModel } from "../src/model-files.ts";
import { SandboxState, sandboxSetting } from "../src/sandbox.ts";
import { TerminalState, backendFor } from "../src/terminal.ts";
import { ToolUsage } from "../src/tools-info.ts";
import { PluginState, SkillTrust } from "../src/plugins.ts";
import { SessionMetaFile } from "../src/session-meta.ts";
import { OriginBook } from "@navvied/engine";
import { ScheduleStore, runInfos } from "../src/schedules.ts";
import type { RunTask } from "../src/schedule-run.ts";
import { SearchIndex } from "../src/search-index.ts";
import { HubLink } from "../src/providers/link.ts";
import { plainModelError } from "../src/presenter.ts";
import { devicesPath, draftsPath, foldersPath, localDir, pluginStatePath, schedulesPath, sessionsDir, terminalStatePath } from "../src/config.ts";
import { main } from "../src/main.ts";
import { fakeIO, remove, startMockModel, tempDir, until } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(() => { mock.stop(); dirs.forEach(remove); });

function place() {
  const state = tempDir(), work = tempDir();
  dirs.push(state, work);
  const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_API_KEY: "k", NAVVIED_WINDOW: "100000" };
  return { state, work, env };
}

type Heard = { ev: string; msg?: string; id?: string; items?: unknown[] };

function openHub(p: ReturnType<typeof place>, options: HubOptions = {}) {
  const hub = createHub({ json: false, yes: false, thinking: false, cwd: p.work }, fakeIO({ env: p.env }).io, { watch: false, ...options });
  const heard: Heard[] = [];
  const window = hub.attach({ send: (line) => { heard.push(JSON.parse(String(line))); } }, 0);
  const said = (ev: string, part: string): Heard[] => heard.filter((e) => e.ev === ev && (e.msg ?? "").includes(part));
  return { hub, heard, window, said, send: (cmd: object) => { window.command(JSON.stringify(cmd)); } };
}

const put = (file: string, text: string): string => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); return text; };

const warnings = () => {
  const warned: string[] = [];
  const hear = (warning: Error): void => { warned.push(warning.message); };
  process.on("warning", hear);
  return { all: () => warned.join("\n"), stop: () => { process.off("warning", hear); } };
};

const CUT = '{"version":1,';

describe("every store reads by one rule: damaged is refused and left as it is", () => {
  const stores: [string, string, (file: string, folder: string) => (() => unknown)[], (file: string, folder: string) => void][] = [
    ["the sandbox choice", "sandbox.json", (f) => [() => new SandboxState(f).get(), () => sandboxSetting(new SandboxState(f), undefined), () => new SandboxState(f).set({ network: true })], () => undefined],
    ["where commands run", "terminal.json", (f) => [() => new TerminalState(f).chosen(), () => backendFor(new TerminalState(f), undefined)], () => undefined],
    ["unsent text", "drafts.json", (f) => [() => new DraftStore(f).list()], (f) => new DraftStore(f).set("a", "b")],
    ["files conversations wrote", "artifacts.json", (f) => [() => new ArtifactBook(f).list()], (f) => { new ArtifactBook(f).add("c", "x"); new ArtifactBook(f).forget("c"); }],
    ["folders", "folders.json", (f, d) => [() => new FolderBook(f).offered(d)], (f, d) => new FolderBook(f).used(d)],
    ["tool counts", "tool-usage.json", (f) => [() => new ToolUsage(f).counts()], (f) => new ToolUsage(f).add("Bash")],
  ];

  for (const [what, name, refused, convenient] of stores) {
    test(what, () => {
      const folder = tempDir(); dirs.push(folder);
      const file = join(folder, name), text = put(file, CUT);
      for (const read of refused(file, folder)) expect(read).toThrow(`${name} is damaged`);
      const heard = warnings();
      try { convenient(file, folder); } finally { heard.stop(); }
      expect(readFileSync(file, "utf8")).toBe(text);
    });
  }

  test("the list of downloaded models", () => {
    const local = tempDir(); dirs.push(local);
    const file = join(local, "models", "installed.json"), text = put(file, "[{");
    expect(() => installedModels(local)).toThrow("installed.json is damaged");
    expect(() => removeModel(local, "a/b", "c.gguf")).toThrow("installed.json is damaged");
    expect(readFileSync(file, "utf8")).toBe(text);
  });

  test("paired devices: nobody is let in and nothing is written over", () => {
    const p = place(), file = devicesPath(p.env), text = put(file, CUT);
    const heard = warnings();
    try {
      const store = new DeviceStore(file);
      expect(store.list()).toEqual([]);
      expect(() => store.add({ id: "d", kind: "relay", label: "phone", createdAt: 1 })).toThrow("devices.json is damaged");
    } finally { heard.stop(); }
    expect(readFileSync(file, "utf8")).toBe(text);
  });

  test("with the choice of where commands run damaged, no agent is made, so nothing runs on this computer instead", async () => {
    const p = place();
    put(terminalStatePath(p.env), CUT);
    const { hub } = openHub(p);
    try {
      expect(hub.created()).toBeUndefined();
      expect(hub.error()).toContain("terminal.json is damaged");
    } finally { await hub.stop(); }
  });

  test("one wrong entry refuses the whole file: nothing is dropped quietly", () => {
    const folder = tempDir(); dirs.push(folder);
    const cases: [string, string, (file: string) => unknown][] = [
      ["meta.json", '{"titles":{"a":"A","b":7}}', (f) => new SessionMetaFile(f).read()],
      ["pins.json", '{"pinned":["a",3]}', (f) => new SessionMetaFile(f).update(() => undefined)],
      ["plugins.json", '{"disabled":["a",3]}', (f) => new PluginState(f).set("b", false)],
      ["trust.json", '{"denied":[null]}', (f) => new SkillTrust(f).answer({ name: "s", hash: "h" }, true)],
      ["runs.json", '{"jobs":[{"id":"a","cron":"","every":60000,"prompt":"p","cwd":".","mode":"plan","created":1,"runs":"oops"}]}', (f) => new ScheduleStore(f, new OriginBook()).markRun("a", 5)],
      ["nowhere.json", '{"jobs":[{"id":"a","cron":"","prompt":"p","mode":"plan","created":1}]}', (f) => new ScheduleStore(f, new OriginBook()).list()],
    ];
    for (const [name, text, use] of cases) {
      const file = join(folder, name);
      put(file, text);
      expect(() => use(file)).toThrow(`${name} is damaged`);
      expect(readFileSync(file, "utf8")).toBe(text);
    }
  });
});

describe("a refusal that answers no command", () => {
  test("never answers the screen that waits, which still gets its own answer", async () => {
    const shown: string[] = [];
    const link = new HubLink(() => undefined, (e) => shown.push(e.ev));
    const waiting = link.call("providers", { cmd: "providers" });
    expect(link.onEvent({ ev: "state.refused", file: "schedules.json", msg: "schedules.json is damaged" })).toBe(false);
    link.onEvent({ ev: "providers", items: [] });
    expect(await waiting).toEqual({ ev: "providers", items: [] });
  });

  test("goes out as its own kind, once for each change of the file", async () => {
    const p = place(), file = schedulesPath(p.env);
    put(file, CUT);
    const open = openHub(p, { engine: true });
    const round = (): Promise<void> => new Promise((done) => { open.hub.command(JSON.stringify({ cmd: "schedule.due" }), () => done()); });
    try {
      await until(() => open.said("state.refused", "schedules.json is damaged").length > 0);
      await round();
      expect(open.said("state.refused", "schedules.json")).toHaveLength(1);
      expect(open.said("error", "schedules.json")).toEqual([]);
      put(file, `${CUT}"jobs":`);
      await round();
      await round();
      expect(open.said("state.refused", "schedules.json")).toHaveLength(2);
    } finally { await open.hub.stop(); }
  });

  test("from the list of tasks, when a run ends on a file damaged meanwhile, is said and breaks nothing", async () => {
    const p = place(), file = schedulesPath(p.env);
    const job = new ScheduleStore(file, new OriginBook()).add({ cron: "0 9 * * *", prompt: "tidy", cwd: p.work });
    if (typeof job === "string") throw new Error(job);
    const runner: RunTask = async (due) => { put(file, CUT); return { job: due, code: 0, text: "", file: "" }; };
    const unhandled: unknown[] = [];
    const hear = (reason: unknown): void => { unhandled.push(reason); };
    process.on("unhandledRejection", hear);
    const open = openHub(p, { runner });
    try {
      open.send({ cmd: "schedule.run", id: job.id });
      await until(() => open.said("state.refused", "schedules.json is damaged").length > 0);
      await new Promise((done) => setImmediate(done));
      expect(unhandled).toEqual([]);
    } finally { process.off("unhandledRejection", hear); await open.hub.stop(); }
  });

  test("from the list of tools, told again on its own after the media answer came, is said and breaks nothing", async () => {
    const p = place();
    const unhandled: unknown[] = [];
    const hear = (reason: unknown): void => { unhandled.push(reason); };
    process.on("unhandledRejection", hear);
    const open = openHub(p);
    try {
      open.send({ cmd: "tools" });
      put(pluginStatePath(p.env), CUT);
      await until(() => open.said("state.refused", "plugins.json is damaged").length > 0 || unhandled.length > 0);
      expect(unhandled).toEqual([]);
    } finally { process.off("unhandledRejection", hear); await open.hub.stop(); }
  }, 30_000);

  test("of the folder list, while an agent says what it can do, does not stop the conversation", async () => {
    const p = place();
    put(foldersPath(p.env), CUT);
    const open = openHub(p);
    try {
      open.send({ cmd: "prompt", text: "hello there", qid: "q1" });
      await until(() => open.heard.some((e) => e.ev === "done"));
      expect(open.said("state.refused", "folders.json is damaged")).toHaveLength(1);
    } finally { await open.hub.stop(); }
  }, 30_000);

  test("of text being typed is not sent as the failure of a message", async () => {
    const p = place();
    put(draftsPath(p.env), CUT);
    const open = openHub(p);
    const heard = warnings();
    try {
      open.send({ cmd: "draft", key: "a", text: "half a sentence" });
      expect(open.said("state.refused", "drafts.json is damaged")).toHaveLength(1);
      expect(open.said("error", "drafts.json")).toEqual([]);
    } finally { heard.stop(); await open.hub.stop(); }
  });

  test("while the list of downloaded models is asked for, answers who asked", async () => {
    const p = place();
    put(join(localDir(p.env), "models", "installed.json"), CUT);
    const open = openHub(p);
    try {
      open.send({ cmd: "local.models" });
      expect(open.said("error", "installed.json is damaged")).toHaveLength(1);
    } finally { await open.hub.stop(); }
  });

  test("on opening a conversation does not stop it being opened", async () => {
    const p = place();
    const first = openHub(p);
    first.send({ cmd: "prompt", text: "hello there", qid: "q1" });
    await until(() => first.heard.some((e) => e.ev === "done"));
    const id = first.heard.find((e) => e.ev === "session")!.id!;
    await first.hub.stop();
    put(join(dirname(sessionsDir(p.env)), "sessions-meta.json"), CUT);
    const open = openHub(p);
    try {
      open.send({ cmd: "load", id });
      await until(() => open.heard.some((e) => e.ev === "loaded"));
      expect(open.said("state.refused", "sessions-meta.json is damaged")).toHaveLength(1);
      expect(open.said("error", "sessions-meta.json")).toEqual([]);
    } finally { await open.hub.stop(); }
  }, 30_000);
});

describe("a conversation that is deleted", () => {
  test("is not told as deleted when the system refuses to delete its saved copy", async () => {
    const p = place();
    const open = openHub(p);
    const saved = join(sessionsDir(p.env), "kept.json");
    mkdirSync(join(saved, "in-the-way"), { recursive: true });
    try {
      open.send({ cmd: "remove", id: "kept" });
      expect(open.said("error", "kept.json was not deleted")).toHaveLength(1);
      expect(existsSync(saved)).toBe(true);
    } finally { await open.hub.stop(); }
  });

  test("goes on when only its search entry cannot be removed, and that is said in the log", async () => {
    const p = place();
    const open = openHub(p);
    const heard = warnings();
    const broken = spyOn(SearchIndex.prototype, "remove").mockImplementation(() => { throw new Error("the index is locked"); });
    try {
      open.send({ cmd: "remove", id: "gone" });
      await new Promise((done) => setImmediate(done));
      expect(open.said("error", "")).toEqual([]);
      expect(heard.all()).toContain("the search index was not updated (the index is locked)");
    } finally { broken.mockRestore(); heard.stop(); await open.hub.stop(); }
  });
});

describe("a run marked running whose process is gone", () => {
  const due = (p: ReturnType<typeof place>) => {
    const store = new ScheduleStore(schedulesPath(p.env), new OriginBook());
    const job = store.add({ every: 3_600_000, start: 0, prompt: "tidy", cwd: p.work }, 0);
    if (typeof job === "string") throw new Error(job);
    return { store, job };
  };

  test("is closed as ended with an unknown result when the program starts, and shown so", async () => {
    const p = place(), { store, job } = due(p);
    store.markRun(job.id, Date.now());
    const open = openHub(p, { engine: true });
    try {
      await until(() => store.list()[0]!.runs![0]!.unknown === true);
      expect(store.list()[0]!.runs![0]).toMatchObject({ code: null, unknown: true });
      expect(runInfos(store.list()[0]!, 1)[0]!.outcome).toBe("unknown");
      open.send({ cmd: "schedules" });
      expect((open.heard.filter((e) => e.ev === "schedules").at(-1)!.items![0] as { lastUnknown?: boolean }).lastUnknown).toBe(true);
    } finally { await open.hub.stop(); }
  }, 30_000);
});

describe("a task that is due", () => {
  test("is started once when two programs both saw it due before either marked it", async () => {
    const p = place(), file = schedulesPath(p.env);
    const job = new ScheduleStore(file, new OriginBook()).add({ every: 3_600_000, start: 0, prompt: "tidy", cwd: p.work }, 0);
    if (typeof job === "string") throw new Error(job);
    const programs = [new ScheduleStore(file, new OriginBook()), new ScheduleStore(file, new OriginBook())];
    expect(programs.map((store) => store.markRun(job.id, 10_000_000, 7_200_000))).toEqual([true, false]);
    expect(new ScheduleStore(file, new OriginBook()).list()[0]!.runs).toHaveLength(1);
  });
});

describe("what the terminal shows", () => {
  test("a file keeps its own name at the start of a sentence", () => {
    expect(plainModelError("sessions-meta.json is damaged, so it was not used.")).toStartWith("sessions-meta.json");
    expect(plainModelError("that did not work")).toBe("That did not work");
  });

  test("a warning of the program is drawn on the screen, once, instead of being printed past it", async () => {
    const p = place();
    put(devicesPath(p.env), CUT);
    const f = fakeIO({ env: p.env, interactive: true });
    const done = main(["chat", "--cwd", p.work], f.io);
    await until(() => f.err().includes("! devices.json is damaged"), 30_000);
    process.emitWarning("a thing worth knowing");
    process.emitWarning("a thing worth knowing");
    await until(() => f.err().includes("a thing worth knowing"));
    f.input.push("/exit\n");
    await done;
    expect(f.err().split("a thing worth knowing")).toHaveLength(2);
    expect(process.listeners("warning").length).toBeGreaterThan(0);
  }, 60_000);
});
