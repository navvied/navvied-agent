import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "../src/main.ts";
import type { Choice } from "../src/io.ts";
import { fakeIO, remove, startMockModel, stopEngines, tempDir, until } from "./helpers.ts";
import { sshServerHere, startSshServer } from "./ssh-server.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(async () => { await stopEngines(); mock.stop(); dirs.forEach(remove); });

test.skipIf(!sshServerHere)("/ssh adds a server, asks whether to trust it, and the next message is worked on there", async () => {
  const server = await startSshServer({ NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" });
  try {
    const state = tempDir(), work = tempDir();
    dirs.push(server.dir, state, work);
    const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000", NAVVIED_SSH_COMMAND: server.command };
    const f = fakeIO({ env, interactive: true });
    const asked: string[] = [];
    const answers = [1, 0];
    const io = { ...f.io, choose: async (title: string, _items: Choice[]) => { asked.push(title); return answers.shift(); }, text: async () => "server" };
    const done = main(["chat", "--cwd", work], io);
    f.input.push("/ssh\n");
    await until(() => f.err().includes("Working on"), 40_000);
    expect(asked).toEqual(["Where should it run?", "Trust this server?"]);
    f.input.push(`write ${join(server.work, "from-the-terminal.txt")}\n`);
    await until(() => existsSync(join(server.work, "from-the-terminal.txt")), 40_000);
    expect(readFileSync(join(server.work, "from-the-terminal.txt"), "utf8")).toBe("hello from the agent\n");
    f.input.push("/exit\n");
    await done;
  } finally { await server.stop(); }
}, 90_000);
