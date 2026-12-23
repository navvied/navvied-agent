import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitEnv } from "../../engine/src/git-env.ts";
import { createHub } from "../src/commands/hub.ts";
import { endHub, fakeIO, remove, startMockModel, tempDir, until } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(() => { mock.stop(); dirs.forEach(remove); });
const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, env: gitEnv(), encoding: "utf8" });

type Ev = { ev: string; id?: string; bg?: string; qid?: string; state?: string; folder?: string; files?: string[]; msg?: string };

function computer(asGit: boolean) {
  const state = tempDir(), work = tempDir();
  dirs.push(state, work);
  if (asGit) {
    git(work, "init", "-q", "-b", "main");
    git(work, "config", "core.autocrlf", "false");
    writeFileSync(join(work, "a.txt"), "one\n");
    git(work, "add", "a.txt");
    git(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "a");
  }
  const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
  const hub = createHub({ json: false, yes: false, thinking: false, cwd: work, mode: "auto" } as never, fakeIO({ env }).io, { watch: false });
  const look = () => {
    const got: Ev[] = [];
    const window = hub.attach({ owner: true, send: (line) => { got.push(JSON.parse(String(line))); } }, 0);
    return { got, send: (cmd: object): void => window.command(JSON.stringify(cmd)), here: (ev: string) => got.filter((e) => e.ev === ev && e.bg === undefined), open: () => got.filter((e) => (e.ev === "session" || e.ev === "loaded") && e.bg === undefined).at(-1)!.id! };
  };
  return { work, hub, look, end: () => endHub(hub) };
}

const letOneGo = async (): Promise<void> => { await until(() => mock.streaming() > 0); mock.release(); };

async function twoInOneFolder(pc: ReturnType<typeof computer>) {
  const a = pc.look(), b = pc.look();
  b.send({ cmd: "new" });
  await until(() => b.here("session").length > 0 && b.open() !== a.open());
  a.send({ cmd: "prompt", text: "held one", qid: "q1", mode: "auto" });
  await until(() => a.here("taken").length === 1);
  return { a, b };
}

describe("two conversations in one folder", () => {
  test("of a git project: the second works in a copy, and its work is merged when asked", async () => {
    const pc = computer(true);
    const { a, b } = await twoInOneFolder(pc);
    b.send({ cmd: "prompt", text: `write ${join("copy-of-b", "b.txt")}`, qid: "q2", mode: "auto" });
    await until(() => b.here("copy").length === 1);
    const copy = b.here("copy")[0]!;
    expect(copy).toMatchObject({ state: "made" });
    expect(copy.folder).not.toBe(pc.work);
    await until(() => b.here("done").length === 1);
    expect(existsSync(join(pc.work, "copy-of-b", "b.txt"))).toBe(false);
    b.send({ cmd: "copy.merge" });
    await until(() => b.here("copy").length === 2);
    expect(b.here("copy")[1]).toMatchObject({ state: "merged", folder: pc.work, files: ["copy-of-b/b.txt"] });
    expect(readFileSync(join(pc.work, "copy-of-b", "b.txt"), "utf8")).toBe("hello from the agent\n");
    expect(existsSync(copy.folder!)).toBe(false);
    await letOneGo();
    await until(() => a.here("done").length === 1);
    await pc.end();
  });

  test("of a folder that is no git project: the second works in it at once, as the first does", async () => {
    const pc = computer(false);
    const { a, b } = await twoInOneFolder(pc);
    b.send({ cmd: "prompt", text: "hello", qid: "q2", mode: "auto" });
    await until(() => b.here("taken").length === 1);
    expect(b.here("queued")).toEqual([]);
    expect(b.here("copy")).toEqual([]);
    await letOneGo();
    await until(() => a.here("done").length === 1);
    await until(() => b.here("done").length === 1);
    await pc.end();
  });

  test("a conversation that does not work in a copy is told so", async () => {
    const pc = computer(true);
    const a = pc.look();
    a.send({ cmd: "copy.merge" });
    await until(() => a.here("error").length === 1);
    expect(a.here("error")[0]!.msg).toBe("This conversation does not work in a copy of the project.");
    await pc.end();
  });
});
