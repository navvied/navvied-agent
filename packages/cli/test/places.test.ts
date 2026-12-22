import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { EngineEvent } from "@navvied/protocol";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { viewEngine } from "../src/engine-view.ts";
import { configuredHosts, PlaceBook } from "../src/places.ts";
import { fakeIO, remove, startMockModel, stopEngines, tempDir, until } from "./helpers.ts";
import { sshServerHere, startSshServer } from "./ssh-server.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(async () => { await stopEngines(); mock.stop(); dirs.forEach(remove); });

async function laptopAndServer(ssh?: (server: Awaited<ReturnType<typeof startSshServer>>) => string, serverHasAModel = true) {
  const server = await startSshServer(serverHasAModel ? { NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" } : {});
  dirs.push(server.dir);
  const state = tempDir();
  dirs.push(state);
  const env = { ...process.env, HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_GUEST_MODELS: "0", NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000", NAVVIED_API_KEY: "key-of-this-computer", NAVVIED_SSH_COMMAND: ssh ? ssh(server) : server.command };
  const at = await fakeIO({ env }).io.reach!();
  const heard: EngineEvent[] = [];
  const window = await viewEngine(at, { event: (e) => { heard.push(e); }, lost: () => undefined, fresh: () => undefined }, "from now on");
  const ask = (cmd: object): Promise<EngineEvent> => new Promise((done) => { window.send(cmd, (e) => { heard.push(e); done(e); }); });
  return { server, state, window, heard, ask, send: (cmd: object): void => window.send(cmd, (e) => { heard.push(e); }) };
}

describe.skipIf(!sshServerHere)("working on a server over SSH", () => {
  test("a new server's fingerprint is asked, navvied there runs the work in the folder asked, and the server's engine stays", async () => {
    const r = await laptopAndServer();
    const listed = await r.ask({ cmd: "place.add", host: "server" });
    expect(listed).toMatchObject({ ev: "places", items: [{ host: "server", name: "server" }] });
    const id = (listed as Extract<EngineEvent, { ev: "places" }>).added!;
    r.send({ cmd: "place", id, folder: r.server.work });
    await until(() => r.heard.some((e) => e.ev === "place.asking"));
    const asking = r.heard.find((e) => e.ev === "place.asking") as Extract<EngineEvent, { ev: "place.asking" }>;
    expect(asking.prompt).toContain("fingerprint");
    expect(asking.secret).toBe(false);
    r.send({ cmd: "place.answer", id: asking.id, text: "yes" });
    await until(() => r.heard.some((e) => e.ev === "place.state" && e.state === "ready"), 30_000);
    r.send({ cmd: "prompt", text: `write ${join(r.server.work, "made-there.txt")}`, qid: "q1", mode: "auto" });
    await until(() => r.heard.some((e) => e.ev === "done"), 30_000);
    expect(readFileSync(join(r.server.work, "made-there.txt"), "utf8")).toBe("hello from the agent\n");
    expect(existsSync(join(r.server.home, "navvied", "engine.json"))).toBe(true);
    expect(existsSync(join(r.state, "navvied", "sessions")) ? readdirSync(join(r.state, "navvied", "sessions")) : []).toEqual([]);
    r.window.close();
    r.server.stop();
  }, 90_000);

  test("a server with no model of its own uses this computer's, and the key never reaches the server", async () => {
    const r = await laptopAndServer((server) => `${server.command} -o StrictHostKeyChecking=no`, false);
    const listed = await r.ask({ cmd: "place.add", host: "server" }) as Extract<EngineEvent, { ev: "places" }>;
    r.send({ cmd: "place", id: listed.added!, folder: r.server.work });
    await until(() => r.heard.some((e) => e.ev === "place.state" && (e.state === "ready" || e.state === "failed")), 30_000);
    const before = mock.requests.length;
    r.send({ cmd: "prompt", text: "hello from the server", qid: "q1", mode: "auto" });
    await until(() => r.heard.some((e) => e.ev === "done"), 30_000);
    expect(r.heard.filter((e) => e.ev === "text").map((e) => (e as { text: string }).text).join("")).toContain("all done here");
    expect(mock.requests.slice(before).map((q) => q.auth)).toContain("Bearer key-of-this-computer");
    const kept = readdirSync(r.server.home, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => { try { return readFileSync(join(f.parentPath, f.name), "utf8"); } catch { return ""; } }).join("\n");
    expect(kept).not.toContain("key-of-this-computer");
    r.window.close();
    r.server.stop();
  }, 90_000);

  test("a password ssh asks for is asked of the window, given to ssh only, and kept nowhere", async () => {
    const secret = "correct horse battery";
    const r = await laptopAndServer((server) => {
      const fake = join(server.dir, "ssh-with-password");
      writeFileSync(fake, `#!/bin/sh\n[ "$("$SSH_ASKPASS" "you@server's password: ")" = "${secret}" ] || exit 255\nexec ssh -F ${server.config} -o StrictHostKeyChecking=no "$@"\n`, { mode: 0o755 });
      return fake;
    });
    const listed = await r.ask({ cmd: "place.add", host: "server" }) as Extract<EngineEvent, { ev: "places" }>;
    r.send({ cmd: "place", id: listed.added!, folder: r.server.work });
    await until(() => r.heard.some((e) => e.ev === "place.asking"));
    const asking = r.heard.find((e) => e.ev === "place.asking") as Extract<EngineEvent, { ev: "place.asking" }>;
    expect(asking).toMatchObject({ prompt: "you@server's password:", secret: true });
    const answered = new Set<string>();
    await until(() => {
      for (const e of r.heard) if (e.ev === "place.asking" && !answered.has(e.id)) { answered.add(e.id); r.send({ cmd: "place.answer", id: e.id, text: secret }); }
      return r.heard.some((e) => e.ev === "place.state" && (e.state === "ready" || e.state === "failed"));
    }, 30_000);
    expect(r.heard.filter((e) => e.ev === "place.state").map((e) => (e as { state: string }).state)).toContain("ready");
    const kept = (dir: string): string => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => { try { return readFileSync(join(f.parentPath, f.name), "utf8"); } catch { return ""; } }).join("\n");
    expect(kept(r.state)).not.toContain(secret);
    expect(JSON.stringify(r.heard)).not.toContain(secret);
    r.window.close();
    r.server.stop();
  }, 90_000);

  test("a server that cannot be reached is said in the words of ssh", async () => {
    const r = await laptopAndServer();
    const listed = await r.ask({ cmd: "place.add", host: "nobody@127.0.0.1", port: 1 }) as Extract<EngineEvent, { ev: "places" }>;
    r.send({ cmd: "place", id: listed.added! });
    await until(() => r.heard.some((e) => e.ev === "place.state" && e.state === "failed"), 30_000);
    expect((r.heard.find((e) => e.ev === "place.state" && e.state === "failed") as { said?: string }).said).toMatch(/refused|connect/i);
    r.window.close();
    r.server.stop();
  }, 60_000);
});

describe("the list of servers", () => {
  test("refuses what is no server, keeps one entry for each, and offers the hosts of the SSH configuration", () => {
    const dir = tempDir();
    dirs.push(dir);
    const book = new PlaceBook(join(dir, "places.json"));
    expect(book.add({ host: "-oProxyCommand=evil" })).toEqual({ error: "Give the server as user@address, or a name from your SSH configuration." });
    const first = book.add({ host: "me@box.example", port: 2222 });
    expect(book.add({ host: "me@box.example", port: 2222 })).toEqual(first);
    expect(new PlaceBook(join(dir, "places.json")).list()).toHaveLength(1);
    writeFileSync(join(dir, ".ssh-config-home"), "");
    const home = tempDir();
    dirs.push(home);
    Bun.spawnSync(["mkdir", "-p", join(home, ".ssh")]);
    writeFileSync(join(home, ".ssh", "config"), "Host box jarvis\n  HostName 10.0.0.1\nHost *.internal\nHost !bad\n");
    expect(configuredHosts(home)).toEqual(["box", "jarvis"]);
  });
});

describe("in Navvied Cloud", () => {
  test("no server can be reached: the engine does not offer it and refuses every command of it", async () => {
    const { createHub } = await import("../src/commands/hub.ts");
    const state = tempDir(), work = tempDir();
    dirs.push(state, work);
    const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
    const hub = createHub({ json: false, yes: false, thinking: false, cwd: work, sandboxed: true } as never, fakeIO({ env }).io, { watch: false });
    const got: { ev: string; msg?: string; places?: boolean }[] = [];
    hub.attach({ owner: true, send: (line) => { got.push(JSON.parse(String(line))); } }, 0);
    await until(() => got.some((e) => e.ev === "caps"));
    expect(got.find((e) => e.ev === "caps")!.places).toBeUndefined();
    const said: string[] = [];
    for (const cmd of [{ cmd: "places" }, { cmd: "place.add", host: "me@box.example" }]) hub.command(JSON.stringify(cmd), (line) => { said.push(JSON.parse(line).msg); });
    await until(() => said.length === 2);
    expect(said).toEqual(["A server is reached from your own computer, not from Navvied Cloud.", "A server is reached from your own computer, not from Navvied Cloud."]);
    await hub.stop();
  });
});

describe("the connection shared by the windows on a server", () => {
  test.skipIf(process.platform === "win32")("lives in a short folder of this person only, never in one another person made or opened", async () => {
    const { chmodSync, mkdirSync, symlinkSync } = await import("node:fs");
    const { sharedConnections, sharingOptions } = await import("../src/ssh-link.ts");
    const uid = process.getuid!();
    const { mkdtempSync } = await import("node:fs");
    const base = mkdtempSync("/tmp/nv-");
    dirs.push(base);
    const made = sharedConnections(uid, base)!;
    expect(made).toBe(join(base, `navvied-ssh-${uid}`));
    expect(sharingOptions(made, 60).find((o) => o.startsWith("ControlPath="))!.length - "ControlPath=".length - "%C".length + 40).toBeLessThan(104);
    expect(sharedConnections(uid, join(base, "a".repeat(80)))).toBeUndefined();
    const open = mkdtempSync("/tmp/nv-");
    dirs.push(open);
    mkdirSync(join(open, `navvied-ssh-${uid}`));
    chmodSync(join(open, `navvied-ssh-${uid}`), 0o777);
    expect(sharedConnections(uid, open)).toBeUndefined();
    const linked = mkdtempSync("/tmp/nv-");
    dirs.push(linked);
    symlinkSync(made, join(linked, `navvied-ssh-${uid}`));
    expect(sharedConnections(uid, linked)).toBeUndefined();
    expect(sharingOptions(undefined, 60)).toEqual([]);
  });
});
