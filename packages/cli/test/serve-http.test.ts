import { webCommand } from "../src/commands/web.ts";
import { readEngineRecord } from "../src/engine-registry.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseEvent, type Stamped } from "@navvied/protocol";
import { parseOrigin, startHttpServer, type HttpDeps, type HttpServer } from "../src/commands/serve-http.ts";
import type { Options } from "../src/args.ts";
import { SIGN_IN_PROGRAMS } from "../src/presets.ts";
import { pluginStatePath } from "../src/config.ts";
import { fakeIO, fakeSystem, remove, startMockModel, tempDir, until, stopEngines } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
const servers: HttpServer[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(async () => { for (const s of servers) await s.stop(); mock.stop(); dirs.forEach(remove); });

async function start(extra: Partial<Options> = {}, env: Record<string, string> = {}, deps: HttpDeps = {}) {
  const state = tempDir(), work = tempDir(), web = tempDir();
  dirs.push(state, work, web);
  const io = fakeIO({ env: { HOME: state, XDG_STATE_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000", ...env } }).io;
  const started = await startHttpServer({ json: false, yes: false, thinking: false, port: 0, cwd: work, web, ...extra }, io, deps);
  if (!started.ok) throw new Error(started.error);
  servers.push(started.server);
  const { server } = started;
  return { server, web, work, base: `http://127.0.0.1:${server.port}`, ws: (query = "", headers: Record<string, string> = {}) => new WebSocket(`ws://127.0.0.1:${server.port}/ws?token=${server.token}${query}`, { headers } as never) };
}

function collect(ws: WebSocket): Stamped[] {
  const got: Stamped[] = [];
  ws.onmessage = (m) => { const r = parseEvent(String(m.data)); if (r.ok && r.value.ev !== "synced") got.push(r.value); };
  return got;
}
const opened = (ws: WebSocket): Promise<void> => new Promise((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("socket error")); });

describe("serve --http for a page on another site", () => {
  const SITE = "https://beta.example";
  const upgrade = { connection: "Upgrade", upgrade: "websocket", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13" };

  test("an allowed site gets CORS and the private-network reply on the preflight and on the info route; others get 403", async () => {
    const { base, server } = await start({ allowOrigins: [SITE] });
    const pre = await fetch(`${base}/api/info`, { method: "OPTIONS", headers: { origin: SITE, "access-control-request-method": "GET", "access-control-request-private-network": "true" } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe(SITE);
    expect(pre.headers.get("access-control-allow-private-network")).toBe("true");
    expect(pre.headers.get("vary")).toBe("Origin");
    expect((await fetch(`${base}/api/info`, { method: "OPTIONS", headers: { origin: "https://evil.example" } })).status).toBe(403);
    expect((await fetch(`${base}/api/info`, { method: "OPTIONS" })).status).toBe(403);

    const ok = await fetch(`${base}/api/info?token=${server.token}`, { headers: { origin: SITE } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("access-control-allow-origin")).toBe(SITE);
    expect((await fetch(`${base}/api/info?token=${server.token}`, { headers: { origin: "https://evil.example" } })).status).toBe(403);
    const denied = await fetch(`${base}/api/info?token=wrong-token-value`, { headers: { origin: SITE } });
    expect(denied.status).toBe(401);
    expect(denied.headers.get("access-control-allow-origin")).toBe(SITE);
  });

  test("the socket opens from an allowed site with the token, and not from another site or without the token", async () => {
    const { base, server, ws } = await start({ allowOrigins: [SITE] });
    const socket = ws("", { origin: SITE });
    const got = collect(socket);
    await opened(socket);
    await until(() => got.some((e) => e.ev === "caps"));
    socket.close();
    expect((await fetch(`${base}/ws?token=${server.token}`, { headers: { ...upgrade, origin: "https://evil.example" } })).status).toBe(403);
    expect((await fetch(`${base}/ws?token=nope-nope-nope-nope`, { headers: { ...upgrade, origin: SITE } })).status).toBe(401);
  });

  test("without --allow-origin a foreign site is refused, and only plain origins are accepted as values", async () => {
    const { base, server } = await start();
    expect((await fetch(`${base}/api/info?token=${server.token}`, { headers: { origin: SITE } })).status).toBe(403);
    for (const bad of ["*", "https://beta.example/app", "ftp://beta.example", "beta.example", ""]) {
      const io = fakeIO({ env: { NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "m" } }).io;
      const r = await startHttpServer({ json: false, yes: false, thinking: false, port: 0, allowOrigins: [bad] }, io);
      expect(r.ok).toBe(false);
    }
    expect(parseOrigin("https://beta.example/")).toBe("https://beta.example");
    expect(parseOrigin("http://localhost:3000")).toBe("http://localhost:3000");
  });
});

describe("serve --http without a model", () => {
  async function bare() {
    const state = tempDir(), work = tempDir();
    dirs.push(state, work);
    const env: Record<string, string> = { HOME: state, XDG_STATE_HOME: state };
    const started = await startHttpServer({ json: false, yes: false, thinking: false, port: 0, cwd: work }, fakeIO({ env }).io);
    if (!started.ok) throw new Error(started.error);
    servers.push(started.server);
    const { server } = started;
    const info = async () => (await (await fetch(`http://127.0.0.1:${server.port}/api/info?token=${server.token}`)).json()) as { model: string | null; session: string | null };
    return { server, env, info, ws: () => new WebSocket(`ws://127.0.0.1:${server.port}/ws?token=${server.token}`) };
  }

  test("it starts, says there is no model, and answers a prompt with a clear error instead of crashing", async () => {
    const { server, info, ws } = await bare();
    expect(server.connected()).toBe(false);
    expect(await info()).toEqual({ ...(await info()), model: null, session: null });
    const socket = ws();
    const got = collect(socket);
    await opened(socket);
    socket.send(JSON.stringify({ cmd: "prompt", text: "hello", qid: "q-1" }));
    await until(() => got.some((e) => e.ev === "done"));
    expect(got.map((e) => e.ev)).toEqual(["engine", "error", "done"]);
    expect((got[1] as { msg: string }).msg).toBe("No model is connected. Run `navvied init`.");
    socket.close();
  });

  test("a model configured later is noticed without anyone asking: connected sockets receive the session by themselves", async () => {
    const { server, env, ws } = await bare();
    const socket = ws();
    const got = collect(socket);
    await opened(socket);
    expect(got).toEqual([]);
    Object.assign(env, { NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" });
    await until(() => got.some((e) => e.ev === "caps"), 4000);
    expect(server.connected()).toBe(true);
    expect(got.slice(0, 3).map((e) => e.ev)).toEqual(["engine", "session", "caps"]);
    socket.close();
  });

  test("when a model is configured later it connects by itself: info reports it, clients get the session, prompts work", async () => {
    const { server, env, info, ws } = await bare();
    const socket = ws();
    const got = collect(socket);
    await opened(socket);
    Object.assign(env, { NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" });
    expect((await info()).model).toBe("mock-model");
    expect(server.connected()).toBe(true);
    await until(() => got.some((e) => e.ev === "caps"));
    expect(got.slice(0, 3).map((e) => e.ev)).toEqual(["engine", "session", "caps"]);
    socket.send(JSON.stringify({ cmd: "prompt", text: "hello", qid: "q-2", mode: "auto" }));
    await until(() => got.some((e) => e.ev === "done"));
    expect(got.filter((e) => e.ev === "text").map((e) => (e as { text: string }).text).join("")).toBe("all done here");
    socket.close();
  });

  test("a damaged configuration is reported as such, not as a missing model", async () => {
    const { env, ws } = await bare();
    const path = join(env.HOME!, "bad.json");
    writeFileSync(path, "{broken");
    env.NAVVIED_CONFIG = path;
    const socket = ws();
    const got = collect(socket);
    await opened(socket);
    socket.send(JSON.stringify({ cmd: "prompt", text: "hello" }));
    await until(() => got.some((e) => e.ev === "done"));
    expect((got[1] as { msg: string }).msg).toMatch(/^No model is connected: .*bad\.json/);
    socket.close();
  });
});

describe("serve --http", () => {
  test("every reply carries the x-navvied header, so a page can tell this server from any other", async () => {
    const { base, server } = await start({ allowOrigins: ["https://beta.example"] });
    for (const path of ["/", "/main.js", "/missing.js", "/api/info", `/api/info?token=${server.token}`]) {
      expect((await fetch(`${base}${path}`)).headers.get("x-navvied")).toMatch(/^\d+(?:\.\d+){2,3}$/);
    }
    const cross = await fetch(`${base}/api/info?token=${server.token}`, { headers: { origin: "https://beta.example" } });
    expect(cross.headers.get("access-control-expose-headers")).toBe("x-navvied");
  });

  test("a client gets the session and capabilities, runs a turn, and the stream is numbered", async () => {
    const { ws } = await start();
    const socket = ws();
    const got = collect(socket);
    await opened(socket);
    socket.send(JSON.stringify({ cmd: "prompt", text: "hello", qid: "q-1", mode: "auto" }));
    await until(() => got.some((e) => e.ev === "done"));
    expect(got.slice(0, 3).map((e) => e.ev)).toEqual(["engine", "session", "caps"]);
    expect(got.filter((e) => e.ev === "text").map((e) => (e as { text: string }).text).join("")).toBe("all done here");
    const seqs = got.filter((e) => e.ev !== "engine").map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    socket.close();
  });

  test("a client that reconnects with ?since receives only what it missed; a fresh one receives a snapshot of the conversation", async () => {
    const { ws } = await start();
    const first = ws();
    const got = collect(first);
    await opened(first);
    first.send(JSON.stringify({ cmd: "prompt", text: "hello", qid: "q-2", mode: "auto" }));
    await until(() => got.some((e) => e.ev === "done"));
    const lastSeen = (got[4] as { seq: number }).seq;
    first.close();
    const seen = got.slice(5).flatMap((e) => (e.seq === undefined ? [] : [e.seq]));

    const resumed = ws(`&since=${lastSeen}`);
    const missed = collect(resumed);
    await opened(resumed);
    const seqs = (): number[] => missed.flatMap((e) => (e.seq === undefined ? [] : [e.seq]));
    await until(() => seen.every((n) => seqs().includes(n)));
    expect(seqs()).toEqual(Array.from({ length: seqs().length }, (_, i) => lastSeen + 1 + i));

    const fresh = ws();
    const all = collect(fresh);
    await opened(fresh);
    await until(() => all.some((e) => e.ev === "loaded") && all.some((e) => e.ev === "caps"));
    expect((all.find((e) => e.ev === "loaded") as unknown as { items: { k: string; text: string; qid?: string }[] }).items).toEqual([{ k: "user", text: "hello", qid: "q-2" }, { k: "assistant", text: "all done here" }]);
    expect(all.filter((e) => e.ev === "text" || e.ev === "done" || e.ev === "taken")).toEqual([]);
    resumed.close(); fresh.close();
  });

  test("two clients see the same events", async () => {
    const { ws } = await start();
    const a = ws(), b = ws();
    const ga = collect(a), gb = collect(b);
    await Promise.all([opened(a), opened(b)]);
    a.send(JSON.stringify({ cmd: "prompt", text: "hello", qid: "q-3", mode: "auto" }));
    await until(() => ga.some((e) => e.ev === "done") && gb.some((e) => e.ev === "done") && ga.at(-1)?.seq === gb.at(-1)?.seq);
    expect(gb.map((e) => e.seq)).toEqual(ga.map((e) => e.seq));
    a.close(); b.close();
  });

  test("one window lists the saved conversations and opens one; the other window stays where it is", async () => {
    const { ws } = await start();
    const a = ws(), b = ws();
    const ga = collect(a), gb = collect(b);
    await Promise.all([opened(a), opened(b)]);
    a.send(JSON.stringify({ cmd: "prompt", text: "remember the alpha topic", qid: "q-s1", mode: "auto" }));
    await until(() => ga.some((e) => e.ev === "done") && gb.some((e) => e.ev === "done"));
    b.send(JSON.stringify({ cmd: "sessions" }));
    await until(() => ga.some((e) => e.ev === "sessions") && gb.some((e) => e.ev === "sessions"));
    const listed = ga.find((e) => e.ev === "sessions") as unknown as { items: { id: string; title: string }[] };
    expect(listed.items[0]!.title).toContain("alpha topic");
    b.send(JSON.stringify({ cmd: "load", id: listed.items[0]!.id }));
    await until(() => gb.some((e) => e.ev === "loaded"));
    expect(ga.some((e) => e.ev === "loaded")).toBe(false);
    const opened1 = gb.find((e) => e.ev === "loaded") as unknown as { items: { k: string; text: string }[] };
    expect(opened1.items[0]).toMatchObject({ k: "user", text: "remember the alpha topic" });
    a.close(); b.close();
  });

  test("a model reached through a program: its conversations are listed for every window and opened in the one that asked", async () => {
    const dir = tempDir(); dirs.push(dir);
    const config = join(dir, "config.json");
    writeFileSync(config, JSON.stringify({ default: "prog", models: { prog: { command: "bun", args: [join(import.meta.dir, "../../stream-engine/test/fake-agent.ts")], window: 100000 } } }));
    const { ws } = await start({ config }, { NAVVIED_BASE_URL: "", NAVVIED_MODEL: "" });
    const a = ws(), b = ws();
    const ga = collect(a), gb = collect(b);
    await Promise.all([opened(a), opened(b)]);
    a.send(JSON.stringify({ cmd: "prompt", text: "hello from the program", qid: "q-p1", mode: "auto" }));
    await until(() => ga.some((e) => e.ev === "done") && gb.some((e) => e.ev === "done"));
    b.send(JSON.stringify({ cmd: "sessions" }));
    await until(() => ga.some((e) => e.ev === "sessions") && gb.some((e) => e.ev === "sessions"));
    const listed = ga.find((e) => e.ev === "sessions") as unknown as { items: { id: string; title: string; messages: number }[] };
    expect(listed.items[0]).toMatchObject({ title: "hello from the program" });
    a.send(JSON.stringify({ cmd: "load", id: listed.items[0]!.id }));
    await until(() => ga.some((e) => e.ev === "loaded"));
    expect(gb.some((e) => e.ev === "loaded")).toBe(false);
    const opened1 = ga.find((e) => e.ev === "loaded") as unknown as { items: { k: string; text: string }[] };
    expect(opened1.items[0]).toMatchObject({ k: "user", text: "hello from the program" });
    expect(typeof (opened1.items[0] as { qid?: unknown }).qid).toBe("string");
    expect(opened1.items.some((i) => i.k === "assistant")).toBe(true);
    a.close(); b.close();
  });

  test("bad input is answered with an error to that client only and the server carries on", async () => {
    const { ws } = await start();
    const a = ws(), b = ws();
    const ga = collect(a), gb = collect(b);
    await Promise.all([opened(a), opened(b)]);
    a.send("not json");
    a.send(JSON.stringify({ cmd: "explode" }));
    await until(() => ga.filter((e) => e.ev === "error").length === 2);
    expect(gb.some((e) => e.ev === "error")).toBe(false);
    a.send(JSON.stringify({ cmd: "prompt", text: "still alive", mode: "auto" }));
    await until(() => ga.some((e) => e.ev === "done"));
    a.close(); b.close();
  });

  test("without the right token nothing is served: the socket and the info route answer 401", async () => {
    const { base, server } = await start();
    expect((await fetch(`${base}/ws?token=wrong`)).status).toBe(401);
    expect((await fetch(`${base}/ws`)).status).toBe(401);
    expect((await fetch(`${base}/api/info`)).status).toBe(401);
    expect((await fetch(`${base}/api/info?token=${server.token}x`)).status).toBe(401);
    const ok = await fetch(`${base}/api/info`, { headers: { authorization: `Bearer ${server.token}` } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ model: "mock-model" });
  });

  test("a page from another site cannot open the socket, and a forged Host is refused on loopback", async () => {
    const { base, server } = await start();
    const blocked = await fetch(`${base}/ws?token=${server.token}`, { headers: { origin: "https://evil.example", connection: "Upgrade", upgrade: "websocket", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13" } });
    expect(blocked.status).toBe(403);
    const rebound = await fetch(`${base}/api/info?token=${server.token}`, { headers: { host: "evil.example" } });
    expect(rebound.status).toBe(403);
  });

  test("it serves the front-end folder, falls back to index.html for app routes, and cannot be walked out of", async () => {
    const { base, web, server } = await start();
    const own = (path: string): Promise<Response> => fetch(`${base}${path}`, { headers: { authorization: `Bearer ${server.token}` } });
    writeFileSync(join(web, "index.html"), "<h1>app</h1>");
    mkdirSync(join(web, "assets"));
    writeFileSync(join(web, "assets", "app.js"), "console.log(1)");
    writeFileSync(join(tempDirOutside(web), "secret.txt"), "top secret");
    const home = await own(`/`);
    expect(await home.text()).toBe("<h1>app</h1>");
    expect(home.headers.get("content-type")).toContain("text/html");
    expect(home.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(home.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await own(`/assets/app.js`)).headers.get("content-type")).toContain("javascript");
    expect(await (await own(`/chat/some-route`)).text()).toBe("<h1>app</h1>");
    expect((await own(`/missing.js`)).status).toBe(404);
    for (const path of ["/..%2f..%2fetc%2fpasswd", "/%2e%2e/%2e%2e/etc/passwd", "/assets/..%2f..%2fsecret.txt", "/outside-link/secret.txt"]) {
      const res = await own(path);
      const body = await res.text();
      expect(body).not.toContain("root:");
      expect(body).not.toContain("top secret");
    }
    expect((await fetch(`${base}/`, { method: "POST" })).status).toBe(405);
  });

  test("a stable token can be supplied; a short one is refused; a missing front-end folder is an error", async () => {
    const stable = await start({}, { NAVVIED_SERVE_TOKEN: "a-long-enough-token-1234" });
    expect(stable.server.token).toBe("a-long-enough-token-1234");
    const io = fakeIO({ env: { NAVVIED_SERVE_TOKEN: "short" } }).io;
    expect(await startHttpServer({ json: false, yes: false, thinking: false, port: 0 }, io)).toEqual({ ok: false, error: "NAVVIED_SERVE_TOKEN must be at least 16 characters" });
    const none = await startHttpServer({ json: false, yes: false, thinking: false, port: 0, web: "/definitely/not/here" }, fakeIO({ env: { NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "m" } }).io);
    expect(none.ok).toBe(false);
  });
});

function tempDirOutside(web: string): string {
  const outside = tempDir();
  dirs.push(outside);
  symlinkSync(outside, join(web, "outside-link"), "junction");
  return outside;
}

describe("a website that asks to be let in, instead of being handed a token", () => {
  const SITE = "https://beta.example";
  const post = (base: string, origin?: string) => fetch(`${base}/api/pair`, { method: "POST", headers: origin ? { origin } : {} });
  const stream = (base: string, id: string, origin?: string, signal?: AbortSignal) => fetch(`${base}/api/pair/${id}/stream`, { headers: origin ? { origin } : {}, ...(signal ? { signal } : {}) });
  const reading = (response: Response) => {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    return async (): Promise<{ state: string; key?: string; expiresIn?: number } | undefined> => {
      for (;;) {
        const at = buffer.indexOf("\n");
        if (at >= 0) {
          const line = buffer.slice(0, at);
          buffer = buffer.slice(at + 1);
          return JSON.parse(line) as { state: string; key?: string };
        }
        const { value, done } = await reader.read();
        if (done) return undefined;
        buffer += decoder.decode(value, { stream: true });
      }
    };
  };
  const answered = async (base: string, id: string, origin: string) => {
    const next = reading(await stream(base, id, origin));
    for (let line = await next(); line; line = await next()) if (line.state !== "waiting") return line;
    throw new Error("no answer");
  };
  const firstUse = async (base: string, origin: string, key: string) => (await fetch(`${base}/api/info`, { headers: { origin, authorization: `Bearer ${key}` } })).status;
  interface DeviceItem { id: string; name: string; added: number; used: number; via: string; removable: boolean }
  const ownerDevices = async (server: { port: number; token: string }) => {
    const events: { ev?: string; items?: DeviceItem[]; failed?: string; msg?: string }[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?token=${server.token}`);
    ws.onmessage = (m) => events.push(JSON.parse(String(m.data)) as (typeof events)[number]);
    await opened(ws);
    const of = (ev: string) => events.filter((e) => e.ev === ev);
    const self = {
      events, ws, of,
      send: (cmd: object) => ws.send(JSON.stringify(cmd)),
      async list(): Promise<DeviceItem[]> {
        const n = of("devices").length;
        self.send({ cmd: "devices" });
        await until(() => of("devices").length > n);
        return of("devices").at(-1)!.items ?? [];
      },
      async removed(id: string): Promise<{ ev?: string; items?: DeviceItem[]; failed?: string; msg?: string }> {
        const n = events.length;
        self.send({ cmd: "devices.remove", id });
        await until(() => events.slice(n).some((e) => e.ev === "devices" || e.ev === "error"));
        return events.slice(n).find((e) => e.ev === "devices" || e.ev === "error")!;
      },
      errors: () => of("error").map((e) => e.msg!),
      close: () => ws.close(),
    };
    return self;
  };
  const asking = () => {
    let say: (d: "once" | "no") => void = () => {};
    return { ask: () => new Promise<"once" | "no">((r) => { say = r; }), say: (d: "once" | "no") => say(d) };
  };
  test("a website withdraws its own pending request: only it can, the terminal's question is closed, and it can ask again at once", async () => {
    const OTHER = "https://other.example";
    const closed: boolean[] = [];
    const { base } = await start({ allowOrigins: [SITE, OTHER] }, {}, { ask: (_q, withdrawn) => new Promise((done) => { const at = closed.push(false) - 1; withdrawn.addEventListener("abort", () => { closed[at] = true; done("no"); }); }) });
    const id = ((await (await post(base, SITE)).json()) as { id: string }).id;
    const next = reading(await stream(base, id, SITE));
    expect((await next())!.state).toBe("waiting");
    const withdraw = (origin?: string) => fetch(`${base}/api/pair/${id}`, { method: "DELETE", headers: origin ? { origin } : {} });
    const preflight = (origin: string) => fetch(`${base}/api/pair/${id}`, { method: "OPTIONS", headers: { origin, "access-control-request-method": "DELETE", "access-control-request-private-network": "true" } });
    const asked = await preflight(SITE);
    expect([asked.status, asked.headers.get("access-control-allow-origin"), asked.headers.get("access-control-allow-private-network")]).toEqual([204, SITE, "true"]);
    expect(asked.headers.get("access-control-allow-methods")!.split(", ")).toContain("DELETE");
    const stranger = await preflight("https://foreign.example");
    expect([stranger.ok, stranger.headers.get("access-control-allow-origin")]).toEqual([false, null]);
    const foreign = await withdraw("https://foreign.example");
    expect([foreign.status, foreign.headers.get("access-control-allow-origin")]).toEqual([404, null]);
    expect(closed).toEqual([false]);
    expect((await withdraw(OTHER)).status).toBe(404);
    expect((await withdraw()).status).toBe(404);
    expect((await post(base, SITE)).status).toBe(429);
    expect(closed).toEqual([false]);
    const gone = await withdraw(SITE);
    expect([gone.status, gone.headers.get("access-control-allow-origin")]).toEqual([204, SITE]);
    expect((await next())!.state).toBe("expired");
    expect(closed).toEqual([true]);
    expect((await post(base, SITE)).status).toBe(200);
  });

  test("through navvied web, a withdrawn request closes the very menu the terminal is showing", async () => {
    const state = tempDir();
    dirs.push(state);
    const menus: AbortSignal[] = [];
    const base_ = fakeIO({ env: { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" }, interactive: true, system: fakeSystem() });
    const io = { ...base_.io, choose: (_title: string, _items: unknown, _at?: number, _frame?: unknown, _watch?: unknown, closed?: AbortSignal) => new Promise<undefined>((done) => { menus.push(closed!); closed!.addEventListener("abort", () => done(undefined)); }) };
    const left = webCommand({ json: false, yes: false, thinking: false, site: SITE }, io);
    await until(() => base_.err().includes("Open this address yourself"));
    const base = `http://127.0.0.1:${readEngineRecord(io.env)!.port}`;
    const { id } = (await (await post(base, SITE)).json()) as { id: string };
    await until(() => menus.length === 1);
    expect(menus.map((m) => m.aborted)).toEqual([false]);
    expect((await fetch(`${base}/api/pair/${id}`, { method: "DELETE", headers: { origin: SITE } })).status).toBe(204);
    await until(() => menus[0]!.aborted);
    base_.interrupt();
    expect(await left).toBe(0);
    await stopEngines();
  });

  const requested = async (base: string) => ((await (await post(base, SITE)).json()) as { id: string }).id;

  test("the answer is pushed on one held response: waiting at once, then one line, then the end", async () => {
    const person = asking();
    const { base } = await start({ allowOrigins: [SITE] }, {}, { ask: person.ask });
    const response = await stream(base, await requested(base), SITE);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/x-ndjson");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("access-control-allow-origin")).toBe(SITE);
    const next = reading(response);
    const first = await next();
    expect(first?.state).toBe("waiting");
    expect(first?.expiresIn).toBeGreaterThan(100);
    person.say("once");
    const second = await next();
    expect(second?.state).toBe("allowed");
    expect(second?.key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await next()).toBeUndefined();
  });
  test("only the website that asked gets the stream, the preflight is answered, and the old poll route is gone", async () => {
    const { base } = await start({ allowOrigins: [SITE, "https://other.example"] }, {}, { ask: asking().ask });
    const id = await requested(base);
    for (const response of [await stream(base, id, "https://other.example"), await stream(base, id), await stream(base, "unknownunknown", SITE)]) {
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("not found\n");
    }
    const preflight = await fetch(`${base}/api/pair/${id}/stream`, { method: "OPTIONS", headers: { origin: SITE, "access-control-request-method": "GET", "access-control-request-private-network": "true" } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-private-network")).toBe("true");
    expect((await fetch(`${base}/api/pair/${id}`, { headers: { origin: SITE } })).status).toBe(401);
  });
  test("a page that dropped the stream before the answer gets the key on a new one", async () => {
    const person = asking();
    const { base } = await start({ allowOrigins: [SITE] }, {}, { ask: person.ask });
    const id = await requested(base);
    const dropped = new AbortController();
    expect((await reading(await stream(base, id, SITE, dropped.signal))())?.state).toBe("waiting");
    dropped.abort();
    const next = reading(await stream(base, id, SITE));
    expect((await next())?.state).toBe("waiting");
    person.say("once");
    expect((await next())?.key).toBeDefined();
  });
  test("a stream that waits longer than the server's usual idle limit stays open", async () => {
    const person = asking();
    const { base } = await start({ allowOrigins: [SITE] }, {}, { ask: person.ask });
    const next = reading(await stream(base, await requested(base), SITE));
    expect((await next())?.state).toBe("waiting");
    const pastIdleLimit = setTimeout(() => person.say("no"), 14_000);
    expect(await next()).toEqual({ state: "denied" });
    clearTimeout(pastIdleLimit);
  }, 40_000);

  test("the person is asked with the code the page is shown; a yes gives the page a key that opens the socket and the info route", async () => {
    const asked: { origin: string; code: string }[] = [];
    const { base, server } = await start({ allowOrigins: [SITE] }, {}, { ask: async (q) => { asked.push(q); return "once"; } });
    const res = await post(base, SITE);
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(SITE);
    const { id, code } = (await res.json()) as { id: string; code: string };
    const done = await answered(base, id, SITE);
    expect(asked).toEqual([{ origin: SITE, code }]);
    expect(done.state).toBe("allowed");
    const key = done.key!;
    expect(key).not.toBe(server.token);

    const info = await fetch(`${base}/api/info`, { headers: { authorization: `Bearer ${key}`, origin: SITE } });
    expect(info.status).toBe(200);
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { protocols: [`navvied-key.${key}`], headers: { origin: SITE } } as never);
    await opened(ws);
    expect(ws.protocol).toBe(`navvied-key.${key}`);
    ws.close();
  });
  test("a wrong key is refused on the socket and the info route", async () => {
    const { base, server } = await start({ allowOrigins: [SITE] }, {}, { ask: async () => "once" });
    expect((await fetch(`${base}/api/info`, { headers: { authorization: "Bearer nope" } })).status).toBe(401);
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { protocols: ["navvied-key.nope"], headers: { origin: SITE } } as never);
    await expect(opened(ws)).rejects.toThrow();
  });
  test("a website that is not allowed, or a request with no origin, is refused and the person is never asked", async () => {
    let asked = 0;
    const { base } = await start({ allowOrigins: [SITE] }, {}, { ask: async () => { asked++; return "once"; } });
    expect((await post(base, "https://evil.example")).status).toBe(403);
    expect((await post(base)).status).toBe(403);
    expect(asked).toBe(0);
  });
  test("a no gives no key", async () => {
    const { base } = await start({ allowOrigins: [SITE] }, {}, { ask: async () => "no" });
    const { id } = (await (await post(base, SITE)).json()) as { id: string };
    expect(await answered(base, id, SITE)).toEqual({ state: "denied" });
  });
  test("with no window to ask, the request waits for one: the first window of this computer is asked", async () => {
    const { base, server } = await start({ allowOrigins: [SITE] });
    const { id, code } = (await (await post(base, SITE)).json()) as { id: string; code: string };
    const window = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, [`navvied-key.${server.token}`]);
    const got = collect(window);
    await until(() => got.some((e) => e.ev === "device.asking"));
    const question = got.find((e) => e.ev === "device.asking") as unknown as { id: string; origin: string; code: string };
    expect(question).toMatchObject({ origin: SITE, code });
    window.send(JSON.stringify({ cmd: "device.answer", id: question.id, choice: "no" }));
    expect(await answered(base, id, SITE)).toEqual({ state: "denied" });
    window.close();
  });
  test("a website that is removed while its socket is open is cut off: the next thing it sends is not carried out and the socket closes", async () => {
    const { base, server } = await start({ allowOrigins: [SITE] }, {}, { ask: async () => "always" });
    const { id } = (await (await post(base, SITE)).json()) as { id: string };
    const key = (await answered(base, id, SITE)).key!;
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { protocols: [`navvied-key.${key}`], headers: { origin: SITE } } as never);
    const got: string[] = [];
    ws.onmessage = (m) => { got.push(String(m.data)); };
    const closed = new Promise<number>((resolve) => { ws.onclose = (e) => { resolve((e as { code: number }).code); }; });
    await opened(ws);
    await until(() => got.length > 0);
    const dev = await ownerDevices(server);
    const list = await dev.list();
    expect((await dev.removed(list[0]!.id)).ev).toBe("devices");
    ws.send(JSON.stringify({ cmd: "sessions" }));
    expect(await closed).toBe(4003);
    dev.close();
  });

  test("a request already on its way when its website is removed is refused, and saves nothing", async () => {
    const state = tempDir();
    dirs.push(state);
    const { base, server } = await start({ allowOrigins: [SITE] }, { HOME: state, XDG_CONFIG_HOME: state }, { ask: async () => "always" });
    const { id } = (await (await post(base, SITE)).json()) as { id: string };
    const key = (await answered(base, id, SITE)).key!;
    const body = JSON.stringify({ baseUrl: "http://127.0.0.1:1/v1", model: "planted" });
    let reply = "";
    let ended: () => void = () => undefined;
    const done = new Promise<void>((resolve) => { ended = resolve; });
    const socket = await Bun.connect({ hostname: "127.0.0.1", port: server.port, socket: { data: (_, chunk) => { reply += chunk.toString(); if (reply.includes("\r\n\r\n")) ended(); }, close: () => ended() } });
    socket.write(`POST /api/setup/save HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nOrigin: ${SITE}\r\nAuthorization: Bearer ${key}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body.slice(0, 10)}`);
    await fetch(`${base}/api/info?token=${server.token}`);
    const dev = await ownerDevices(server);
    const list = await dev.list();
    expect((await dev.removed(list[0]!.id)).ev).toBe("devices");
    dev.close();
    socket.write(body.slice(10));
    await done;
    socket.end();
    expect(reply.split("\r\n")[0]).toContain("401");
    expect((await (await fetch(`${base}/api/setup?token=${server.token}`)).text())).not.toContain("planted");
  });

  test("a website allowed on this computer may remove another and itself, as the person may", async () => {
    const OTHER = "https://other.example";
    const { base, server } = await start({ allowOrigins: [SITE, OTHER] }, {}, { ask: async () => "always" });
    const keyOf = async (origin: string): Promise<string> => { const { id } = (await (await post(base, origin)).json()) as { id: string }; const key = (await answered(base, id, origin)).key!; expect(await firstUse(base, origin, key)).toBe(200); return key; };
    const mine = await keyOf(SITE);
    await keyOf(OTHER);
    const owner = await ownerDevices(server);
    const idOf = async (name: string): Promise<string> => (await owner.list()).find((d) => d.name === name)!.id;
    const siteWs = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { protocols: [`navvied-key.${mine}`], headers: { origin: SITE } } as never);
    const siteHeard = collect(siteWs);
    await opened(siteWs);
    const asSite = async (id: string): Promise<void> => { const n = siteHeard.length; siteWs.send(JSON.stringify({ cmd: "devices.remove", id })); await until(() => siteHeard.slice(n).some((e) => e.ev === "devices" || e.ev === "error")); };
    await asSite(await idOf(OTHER));
    expect((await owner.list()).map((d) => d.name)).toEqual([SITE]);
    await asSite(await idOf(SITE));
    expect(await owner.list()).toEqual([]);
    siteWs.close();
    owner.close();
  });

  test.skipIf(process.platform === "win32")("a website let in for this time only is told which file was not saved, never where it is; the person's own page is told both", async () => {
    const state = tempDir();
    dirs.push(state);
    const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state };
    const { base, server } = await start({ allowOrigins: [SITE] }, env, { ask: async () => "once" });
    const { id } = (await (await post(base, SITE)).json()) as { id: string };
    const key = (await answered(base, id, SITE)).key!;
    const refusalOver = async (socket: WebSocket): Promise<string> => {
      const heard = collect(socket);
      await opened(socket);
      socket.send(JSON.stringify({ cmd: "tool.toggle", name: "Bash", enabled: false }));
      await until(() => heard.some((e) => e.ev === "error"));
      socket.close();
      return JSON.stringify(heard.filter((e) => e.ev === "error"));
    };
    const visiting = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { protocols: [`navvied-key.${key}`], headers: { origin: SITE } } as never);
    await opened(visiting);
    chmodSync(dirname(pluginStatePath(env)), 0o500);
    try {
      const website = await refusalOver(new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { protocols: [`navvied-key.${key}`], headers: { origin: SITE } } as never));
      expect(website).toContain("plugins.json was not saved");
      expect(website).not.toContain(state);
      expect(await refusalOver(new WebSocket(`ws://127.0.0.1:${server.port}/ws?token=${server.token}`))).toContain(pluginStatePath(env));
    } finally { visiting.close(); chmodSync(dirname(pluginStatePath(env)), 0o700); }
  });

  test("a website allowed for this time is listed, and removing it closes it and ends its key", async () => {
    const { base, server } = await start({ allowOrigins: [SITE] }, {}, { ask: async () => "once" });
    const { id } = (await (await post(base, SITE)).json()) as { id: string };
    const key = (await answered(base, id, SITE)).key!;
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { protocols: [`navvied-key.${key}`], headers: { origin: SITE } } as never);
    const closed = new Promise<number>((resolve) => { ws.onclose = (e) => { resolve((e as { code: number }).code); }; });
    await opened(ws);
    const dev = await ownerDevices(server);
    const list = await dev.list();
    expect(list.map((d) => d.name)).toEqual([SITE]);
    expect((await dev.removed(list[0]!.id)).ev).toBe("devices");
    expect(await closed).toBe(4003);
    expect((await fetch(`${base}/api/info`, { headers: { origin: SITE, authorization: `Bearer ${key}` } })).status).toBe(401);
    dev.close();
  });

  test("a website allowed for this time is allowed for one visit: it ends at its last disconnect, and what it scheduled is switched off", async () => {
    const { base, server } = await start({ allowOrigins: [SITE] }, {}, { ask: async () => "once" });
    const { id } = (await (await post(base, SITE)).json()) as { id: string };
    const key = (await answered(base, id, SITE)).key!;
    const socket = (): WebSocket => new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { protocols: [`navvied-key.${key}`], headers: { origin: SITE } } as never);
    const first = socket(), second = socket();
    const heard = collect(second);
    await Promise.all([opened(first), opened(second)]);
    second.send(JSON.stringify({ cmd: "schedule.add", cron: "0 9 * * *", prompt: "left behind" }));
    await until(() => heard.some((e) => e.ev === "schedules"));
    const owner = await ownerDevices(server);
    const listed = async (): Promise<number> => (await owner.list()).length;
    const gone = (ws: WebSocket): Promise<void> => new Promise((resolve) => { ws.onclose = () => { resolve(); }; ws.close(); });
    await gone(first);
    expect(await listed()).toBe(1);
    const own = new WebSocket(`ws://127.0.0.1:${server.port}/ws?token=${server.token}`);
    const mine = collect(own);
    await opened(own);
    await gone(second);
    await until(() => mine.some((e) => e.ev === "schedules" && (e as unknown as { items: { off?: string; enabled: boolean }[] }).items.some((item) => item.off === "device-removed" && !item.enabled)));
    expect(await listed()).toBe(0);
    expect((await fetch(`${base}/api/info`, { headers: { origin: SITE, authorization: `Bearer ${key}` } })).status).toBe(401);
    own.close();
    owner.close();
  });

  test("no local path is sent to a website: not in what the engine says it can do, and not in what it says of itself", async () => {
    const { base, server, work } = await start({ allowOrigins: [SITE] }, {}, { ask: async () => "always" });
    const { id } = (await (await post(base, SITE)).json()) as { id: string };
    const key = (await answered(base, id, SITE)).key!;
    const heardOver = async (socket: WebSocket): Promise<string> => {
      const heard = collect(socket);
      await opened(socket);
      await until(() => heard.some((e) => e.ev === "caps"));
      socket.close();
      return JSON.stringify(heard);
    };
    const info = async (headers: Record<string, string>, query = ""): Promise<string> => (await fetch(`${base}/api/info${query}`, { headers })).text();
    const inJson = (path: string): string => JSON.stringify(path).slice(1, -1);
    const theirs = await heardOver(new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { protocols: [`navvied-key.${key}`], headers: { origin: SITE } } as never));
    expect(theirs).toContain('"folders"');
    expect(theirs).not.toContain(inJson(realpathSync(work)));
    expect(await info({ origin: SITE, authorization: `Bearer ${key}` })).not.toContain(inJson(work));
    expect(await heardOver(new WebSocket(`ws://127.0.0.1:${server.port}/ws?token=${server.token}`))).toContain(inJson(realpathSync(work)));
    expect(await info({}, `?token=${server.token}`)).toContain(inJson(work));
  });

  test("an open socket of a removed website closes with nothing being said", async () => {
    const { base, server } = await start({ allowOrigins: [SITE] }, {}, { ask: async () => "always" });
    const { id } = (await (await post(base, SITE)).json()) as { id: string };
    const key = (await answered(base, id, SITE)).key!;
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { protocols: [`navvied-key.${key}`], headers: { origin: SITE } } as never);
    const closed = new Promise<number>((resolve) => { ws.onclose = (e) => { resolve((e as { code: number }).code); }; });
    await opened(ws);
    const dev = await ownerDevices(server);
    const list = await dev.list();
    await dev.removed(list[0]!.id);
    expect(await closed).toBe(4003);
    dev.close();
  });

  test("a remembered site is listed without any secret, and can be removed; its key then stops working", async () => {
    const { base, server } = await start({ allowOrigins: [SITE] }, {}, { ask: async () => "always" });
    const { id } = (await (await post(base, SITE)).json()) as { id: string };
    const key = (await answered(base, id, SITE)).key!;
    const dev = await ownerDevices(server);
    expect(await dev.list()).toEqual([]);
    expect(await firstUse(base, SITE, key)).toBe(200);
    const list = await dev.list();
    expect(list).toHaveLength(1);
    expect(list[0]!.id.length > 0 && list[0]!.name.length > 0).toBe(true);
    expect(JSON.stringify(dev.events)).not.toContain(key);
    expect((await dev.removed(list[0]!.id)).ev).toBe("devices");
    expect((await fetch(`${base}/api/info`, { headers: { authorization: `Bearer ${key}` } })).status).toBe(401);
    dev.send({ cmd: "devices.remove", id: list[0]!.id });
    await until(() => dev.of("devices").some((e) => e.failed === list[0]!.id));
    dev.close();
  });
});

describe("serve --http for a program that starts it", () => {
  const MAIN = join(import.meta.dir, "../src/main.ts");
  const KEY = "canary-key-for-the-test-0123456789";

  async function launch(extra: string[]) {
    const state = tempDir();
    dirs.push(state);
    const child = Bun.spawn([process.execPath, MAIN, "serve", "--http", "--port", "0", ...extra], {
      stdin: "pipe", stdout: "pipe", stderr: "pipe",
      env: { ...process.env, HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_SERVE_TOKEN: KEY, NAVVIED_NO_UPDATE: "1", NAVVIED_BASE_URL: "", NAVVIED_MODEL: "" },
    });
    let err = "";
    void (async () => { for await (const chunk of child.stderr as unknown as AsyncIterable<Uint8Array>) err += new TextDecoder().decode(chunk); })();
    let out = "";
    void (async () => { for await (const chunk of child.stdout as unknown as AsyncIterable<Uint8Array>) out += new TextDecoder().decode(chunk); })();
    return { child, err: () => err, out: () => out };
  }

  test("prints one ready line with the real port and nothing that holds the key, on either stream", async () => {
    const p = await launch(["--ready-line"]);
    try {
      await until(() => p.err().includes("navvied-ready"));
      const lines = p.err().split("\n").filter((l) => l.startsWith("navvied-ready"));
      expect(lines).toHaveLength(1);
      const { port } = JSON.parse(lines[0]!.slice("navvied-ready ".length)) as { port: number };
      expect(port).toBeGreaterThan(0);
      expect((await fetch(`http://127.0.0.1:${port}/api/info`)).status).toBe(401);
      expect((await fetch(`http://127.0.0.1:${port}/api/info`, { headers: { authorization: `Bearer ${KEY}` } })).status).toBe(200);
      expect(p.err()).not.toContain(KEY);
      expect(p.out()).not.toContain(KEY);
      expect(p.err()).not.toContain("listening");
    } finally { p.child.kill(); }
  });

  test("it keeps running when standard input closes, and says where it listens", async () => {
    const p = await launch([]);
    try {
      await until(() => p.err().includes("navvied is listening."));
      (p.child.stdin as { end(): void }).end();
      await new Promise((r) => setTimeout(r, 400));
      expect(p.child.exitCode).toBeNull();
    } finally { p.child.kill(); }
  });
});

describe("connecting a model from a page", () => {
  const SITE = "https://beta.example";
  let service: ReturnType<typeof Bun.serve>;
  const KEY = "sk-secret-key-for-the-test-0123456789";
  beforeAll(() => {
    service = Bun.serve({ port: 0, fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/v1/models") return req.headers.get("authorization") === `Bearer ${KEY}` ? Response.json({ data: [{ id: "zeta" }, { id: "alpha" }] }) : new Response("no", { status: 401 });
      if (path === "/empty/models") return Response.json({ data: [] });
      return new Response("not found", { status: 404 });
    } });
  });
  afterAll(() => { service.stop(true); });

  const call = (base: string, token: string, path: string, body?: unknown, origin?: string) =>
    fetch(`${base}${path}?token=${token}`, { method: body === undefined ? "GET" : "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }), headers: { ...(origin ? { origin } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) } });
  const noModelEnv = { NAVVIED_BASE_URL: "", NAVVIED_MODEL: "" };

  test("only with the key", async () => {
    const { base } = await start({ allowOrigins: [SITE] }, noModelEnv);
    expect((await fetch(`${base}/api/setup`)).status).toBe(401);
    expect((await fetch(`${base}/api/setup/test`, { method: "POST", body: "{}" })).status).toBe(401);
  });

  test("shows what is on this computer and what is connected, and nothing secret", async () => {
    const { base, server } = await start({ allowOrigins: [SITE] }, noModelEnv);
    const view = (await (await call(base, server.token, "/api/setup")).json()) as { servers: unknown[]; programs: { id: string; label: string; installed: boolean }[]; models: unknown[] };
    expect(Array.isArray(view.servers)).toBe(true);
    expect(view.programs.map((p) => p.id)).toEqual(SIGN_IN_PROGRAMS.map((p) => p.id));
    expect(view.programs.every((p) => typeof p.installed === "boolean" && p.label.length > 5)).toBe(true);
    expect(view.models).toEqual([]);
  });

  test("trying a service lists its models, and says plainly what is wrong with a key or an address", async () => {
    const { base, server } = await start({ allowOrigins: [SITE] }, noModelEnv);
    const good = await (await call(base, server.token, "/api/setup/test", { baseUrl: `http://127.0.0.1:${service.port}/v1`, apiKey: KEY })).json();
    expect(good).toEqual({ ok: true, models: ["alpha", "zeta"] });
    expect(await (await call(base, server.token, "/api/setup/test", { baseUrl: `http://127.0.0.1:${service.port}/v1`, apiKey: "wrong" })).json()).toEqual({ ok: false, reason: "unauthorised" });
    expect(await (await call(base, server.token, "/api/setup/test", { baseUrl: "http://127.0.0.1:1/v1" })).json()).toEqual({ ok: false, reason: "unreachable" });
    expect(await (await call(base, server.token, "/api/setup/test", { baseUrl: "not an address" })).json()).toEqual({ ok: false, reason: "unreachable" });
    expect(await (await call(base, server.token, "/api/setup/test", { baseUrl: `http://127.0.0.1:${service.port}/empty` })).json()).toEqual({ ok: false, reason: "no-models" });
  });

  test("keeping a model writes the private file, connects at once, and the key never comes back", async () => {
    const { base, server } = await start({ allowOrigins: [SITE] }, noModelEnv);
    const saved = await (await call(base, server.token, "/api/setup/save", { baseUrl: `http://127.0.0.1:${service.port}/v1`, model: "alpha", apiKey: KEY })).text();
    expect(JSON.parse(saved)).toEqual({ ok: true, name: "alpha", connected: true });
    expect(saved).not.toContain(KEY);
    const view = await (await call(base, server.token, "/api/setup")).text();
    expect(view).not.toContain(KEY);
    expect(JSON.parse(view).models).toEqual([{ name: "alpha", label: "alpha", how: "On this computer.", current: true }]);
    const info = (await (await fetch(`${base}/api/info?token=${server.token}`)).json()) as { model: string };
    expect(info.model).toBe("alpha");
  });

  test("a second model can be added, and made the one in use afterwards", async () => {
    const { base, server } = await start({ allowOrigins: [SITE] }, noModelEnv);
    await call(base, server.token, "/api/setup/save", { baseUrl: `http://127.0.0.1:${service.port}/v1`, model: "alpha", apiKey: KEY });
    await call(base, server.token, "/api/setup/save", { baseUrl: `http://127.0.0.1:${service.port}/v1`, model: "zeta", apiKey: KEY, makeDefault: false });
    let view = (await (await call(base, server.token, "/api/setup")).json()) as { models: { name: string; current: boolean }[] };
    expect(view.models.map((m) => [m.name, m.current])).toEqual([["alpha", true], ["zeta", false]]);
    expect(await (await call(base, server.token, "/api/setup/use", { name: "zeta" })).json()).toEqual({ ok: true, name: "zeta", connected: true });
    view = (await (await call(base, server.token, "/api/setup")).json()) as typeof view;
    expect(view.models.find((m) => m.current)!.name).toBe("zeta");
    const refused = await call(base, server.token, "/api/setup/use", { name: "nope" });
    expect(refused.status).toBe(404);
  });

  test("a bad address or a missing model name is refused with a reason, and nothing is written", async () => {
    const { base, server } = await start({ allowOrigins: [SITE] }, noModelEnv);
    for (const body of [{ baseUrl: "ftp://x", model: "m" }, { baseUrl: "http://127.0.0.1:1/v1", model: "" }, {}]) {
      const res = await call(base, server.token, "/api/setup/save", body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { ok: boolean; error: string }).error.length).toBeGreaterThan(5);
    }
    expect(((await (await call(base, server.token, "/api/setup")).json()) as { models: unknown[] }).models).toEqual([]);
    expect((await call(base, server.token, "/api/setup/save", undefined)).status).toBe(405);
    const bad = await fetch(`${base}/api/setup/save?token=${server.token}`, { method: "POST", body: "not json" });
    expect(bad.status).toBe(400);
  });

  test("a page from an allowed site gets the answer; one from another site is turned away", async () => {
    const { base, server } = await start({ allowOrigins: [SITE] }, noModelEnv);
    const ok = await call(base, server.token, "/api/setup", undefined, SITE);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("access-control-allow-origin")).toBe(SITE);
    expect((await call(base, server.token, "/api/setup", undefined, "https://evil.example")).status).toBe(403);
  });
});
