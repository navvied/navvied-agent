import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Stamped } from "@navvied/protocol";
import { startHttpServer, type HttpServer } from "../src/commands/serve-http.ts";
import { viewEngine } from "../src/engine-view.ts";
import { fakeIO, remove, startMockModel, tempDir, until } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
const servers: HttpServer[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(async () => { for (const server of servers) await server.stop(); mock.stop(); dirs.forEach(remove); });

const turnHeard = (heard: readonly Stamped[]): boolean => heard.some((x) => x.ev === "agent" && !x.item.busy);

async function engine() {
  const state = tempDir(), work = tempDir();
  dirs.push(state, work);
  const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_API_KEY: "k", NAVVIED_WINDOW: "100000" };
  const started = await startHttpServer({ json: false, yes: false, thinking: false, port: 0, cwd: work }, fakeIO({ env }).io);
  if (!started.ok) throw new Error(started.error);
  servers.push(started.server);
  return { server: started.server, at: { port: started.server.port, token: started.server.token } };
}

async function view(at: { port: number; token: string }) {
  const heard: Stamped[] = [];
  let lost = 0;
  const link = await viewEngine(at, { event: (e) => { heard.push(e); }, lost: () => { lost++; }, fresh: () => undefined });
  return { link, heard, lost: () => lost };
}

describe("a view of the engine", () => {
  test("a message typed in the terminal is seen live in the app and in the web", async () => {
    const e = await engine();
    const terminal = await view(e.at), app = await view(e.at), web = await view(e.at);
    terminal.link.send({ cmd: "prompt", text: "hello from the terminal", qid: "t1" }, (e) => terminal.heard.push(e as Stamped));
    for (const other of [app, web]) {
      await until(() => other.heard.some((x) => x.ev === "done"));
      expect(other.heard.find((x) => x.ev === "user")).toMatchObject({ text: "hello from the terminal", qid: "t1" });
    }
    for (const v of [terminal, app, web]) v.link.close();
  });

  test("with a key the engine does not know there is no view", async () => {
    const e = await engine();
    await expect(viewEngine({ port: e.at.port, token: "not-the-key" }, { event: () => undefined, lost: () => undefined, fresh: () => undefined })).rejects.toThrow("could not be reached");
  });

  test("when the engine goes away the view is told once, and is no longer connected", async () => {
    const e = await engine();
    const v = await view(e.at);
    await e.server.stop();
    await until(() => v.lost() > 0);
    expect(v.lost()).toBe(1);
    expect(v.link.connected()).toBe(false);
  });

  test("a view that closes itself is not told it lost the engine", async () => {
    const e = await engine();
    const v = await view(e.at), watcher = await view(e.at);
    v.link.close();
    await e.server.stop();
    await until(() => watcher.lost() > 0);
    expect(v.lost()).toBe(0);
  });
});

describe("what a command is answered", () => {
  test("every command carries its own request id, and only what carries it back is that command's answer", async () => {
    const asked: { cmd: string; req: string }[] = [];
    const stub = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch: (request, server) => (server.upgrade(request, { headers: { "sec-websocket-protocol": request.headers.get("sec-websocket-protocol")! } }) ? undefined : new Response("no", { status: 400 })),
      websocket: {
        message(ws, frame) {
          asked.push(JSON.parse(String(frame)));
          if (asked.length < 2) return;
          ws.send(JSON.stringify({ ev: "error", msg: "told to every window" }));
          ws.send(JSON.stringify({ ev: "error", msg: "refused the second", req: asked[1]!.req }));
          ws.send(JSON.stringify({ ev: "sessions", items: [], req: asked[0]!.req }));
        },
      },
    });
    try {
      const broadcast: string[] = [], first: string[] = [], second: string[] = [];
      const v = await viewEngine({ port: stub.port!, token: "k" }, { event: (e) => broadcast.push(e.ev), lost: () => undefined, fresh: () => undefined });
      v.send({ cmd: "sessions" }, (e) => first.push(e.ev));
      v.send({ cmd: "remove", id: "x" }, (e) => second.push(e.ev));
      await until(() => first.length > 0);
      expect([broadcast, first, second]).toEqual([["error"], ["sessions"], ["error"]]);
      expect(new Set(asked.map((a) => a.req)).size).toBe(2);
      v.close();
    } finally { await stub.stop(true); }
  });

  test("the engine sends the request id back, to the window that asked and to no other", async () => {
    const e = await engine();
    const asker = await view(e.at), watcher = await view(e.at);
    const replies: Stamped[] = [];
    asker.link.send({ cmd: "not-a-command" } as never, (x) => replies.push(x as Stamped));
    await until(() => replies.length > 0);
    expect(replies[0]!.ev).toBe("error");
    for (const v of [asker, watcher]) expect(v.heard.some((x) => x.ev === "error")).toBe(false);
    asker.link.close(); watcher.link.close();
  });
});

describe("which engine a view talks to", () => {
  test("the first thing a window hears is the engine's instance, the same for every window, and another engine has another", async () => {
    const e = await engine(), otherEngine = await engine();
    const one = await view(e.at), two = await view(e.at), other = await view(otherEngine.at);
    await until(() => two.link.seen() !== undefined && other.link.seen() !== undefined);
    expect(one.heard[0]).toMatchObject({ ev: "engine", instance: expect.any(String) });
    expect(two.heard[0]).toMatchObject({ ev: "engine", instance: expect.any(String) });
    expect(one.link.seen()!.instance).toBe(two.link.seen()!.instance);
    expect(one.link.seen()!.instance).not.toBe(other.link.seen()!.instance);
    for (const v of [one, two, other]) v.link.close();
  });

  test("a view that comes back to the same engine is given only what it missed", async () => {
    const e = await engine();
    const first = await view(e.at);
    first.link.send({ cmd: "prompt", text: "hello", qid: "t1" }, () => undefined);
    await until(() => turnHeard(first.heard));
    const seen = first.link.seen()!;
    first.link.close();
    let fresh = 0;
    const heard: Stamped[] = [];
    const back = await viewEngine(e.at, { event: (x) => { heard.push(x); }, lost: () => undefined, fresh: () => { fresh++; } }, seen);
    await until(() => heard.some((x) => x.ev === "synced"));
    expect(heard.every((x) => !("seq" in x) || x.seq > seen.seq)).toBe(true);
    expect(fresh).toBe(0);
    expect(back.seen()!.instance).toBe(seen.instance);
    back.close();
  });

  test("a view that comes back with nothing missed still knows how far it was", async () => {
    const e = await engine();
    const first = await view(e.at);
    first.link.send({ cmd: "prompt", text: "hello", qid: "t1" }, () => undefined);
    await until(() => turnHeard(first.heard));
    const seen = first.link.seen()!;
    first.link.close();

    const heard2: Stamped[] = [];
    const second = await viewEngine(e.at, { event: (x) => { heard2.push(x); }, lost: () => undefined, fresh: () => undefined }, seen);
    await until(() => heard2.some((x) => x.ev === "synced"));
    expect(second.seen()).toEqual(seen);
    const secondSeen = second.seen()!;
    second.close();

    const heard3: Stamped[] = [];
    const third = await viewEngine(e.at, { event: (x) => { heard3.push(x); }, lost: () => undefined, fresh: () => undefined }, secondSeen);
    await until(() => heard3.some((x) => x.ev === "synced"));
    expect(heard3.filter((x) => "seq" in x)).toEqual([]);
    third.close();
  });

  test("a view that comes back to another engine starts again from nothing", async () => {
    const a = await engine(), b = await engine();
    const first = await view(a.at);
    first.link.send({ cmd: "prompt", text: "hello", qid: "t1" }, () => undefined);
    await until(() => turnHeard(first.heard));
    const seen = first.link.seen()!;
    first.link.close();
    const second = await view(b.at);
    second.link.send({ cmd: "prompt", text: "hello again", qid: "t2" }, () => undefined);
    await until(() => second.heard.some((x) => x.ev === "done"));
    second.link.close();
    const order: string[] = [];
    const heard: Stamped[] = [];
    const back = await viewEngine(b.at, { event: (x) => { order.push("seq" in x ? `seq:${x.seq}` : `ev:${(x as { ev: string }).ev}`); heard.push(x); }, lost: () => undefined, fresh: () => { order.push("fresh"); } }, seen);
    await until(() => heard.some((x) => (x as { ev?: string }).ev === "synced"));
    expect(back.seen()!.instance).not.toBe(seen.instance);
    expect(order[0]).toBe("fresh");
    expect(order.indexOf("ev:engine")).toBeLessThan(order.findIndex((x) => x.startsWith("seq:")));
    const snapshot = heard.find((x) => (x as { ev?: string }).ev === "loaded") as { items?: { text: string }[] } | undefined;
    expect(snapshot?.items?.some((i) => i.text === "hello again")).toBe(true);
    expect(heard.filter((x) => "seq" in x).every((x) => x.seq > 0)).toBe(true);
    back.close();
  });
});
