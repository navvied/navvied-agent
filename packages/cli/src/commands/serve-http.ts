import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { Options } from "../args.ts";
import { relayUrlFor } from "../computer.ts";
import { DeviceStore } from "../devices.ts";
import { accountPath, computerKeyPath, devicesPath, runsInCloud } from "../config.ts";
import { savedComputerId } from "../computer-identity.ts";
import { DeviceDirectory, mayRemove } from "../device-list.ts";
import { signInReplacing, DEFAULT_SERVER, readAccount, type Account } from "../account.ts";
import { disconnectThisComputer, joinFailure } from "../computer.ts";
import { RELAY_PATH, SESSION_PATH, isSitePath, relayTarget, sessionTarget, siteProxy } from "../site-proxy.ts";
import { createPairing, type Admission, type Decision } from "../pairing.ts";
import { createRelayOwner } from "../relay-owner.ts";
import { connectLink } from "../connect-link.ts";
import { pairStream } from "../pair-stream.ts";
import { configPath, loadConfig } from "../config.ts";
import { startWithTheComputer, type Autostart } from "../engine-autostart.ts";
import { discover, listModels, saveModel, useModel } from "../model-setup.ts";
import { createHub, type Attached, type Hub } from "./hub.ts";
import type { A2aRelay } from "../a2a-relay.ts";
import { RelayHost } from "../relay-host.ts";
import { whyOf } from "../why.ts";
import { DEFAULT_SITE } from "./web.ts";
import { VERSION } from "../help.ts";
import { failedRequest, type Report } from "../failed-request.ts";
import { FROM_NOW, KEPT_HERE_SAID, NEW_DEVICE_TITLE, assetCaching, bearerOf, createsLastingAccess, newDeviceSaid, tunnel, type Tunnel } from "@navvied/protocol";
import { NotSaved } from "@navvied/engine";
import type { IO } from "../io.ts";
import { servedPages } from "../served-pages.ts";
import { MCP_PATH } from "@navvied/stream-engine";

const CLOSE = { removed: { code: 4003, reason: "removed" }, unknown: { code: 1013, reason: "try again later" } };
const APP: Admission = { state: () => "allowed" };
const RELAY_ASK_WAIT_MS = 120_000;

const MAX_FRAME = 16 * 1024 * 1024;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const LOOPBACK_BINDS = new Map([["127.0.0.1", "127.0.0.1"], ["localhost", "localhost"], ["0.0.0.0", "127.0.0.1"], ["::", "127.0.0.1"], ["::1", "[::1]"]]);

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".map": "application/json",
};

const SECURITY_HEADERS: Record<string, string> = {
  "x-navvied": VERSION,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "content-security-policy": "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
};

const same = (a: string, b: string): boolean => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export function parseOrigin(text: string): string | undefined {
  try {
    const u = new URL(text);
    return (u.protocol === "https:" || u.protocol === "http:") && u.origin === text.replace(/\/$/, "") ? u.origin : undefined;
  } catch { return undefined; }
}

const PAGE_COOKIE = "navvied-page";
const MOST_PROMPT_CHARS = 2_000;

export interface HttpServer {
  connected(): boolean;
  url: string;
  port: number;
  token: string;
  a2a(relay: A2aRelay | undefined): void;
  stop(): Promise<void>;
}

export interface HttpDeps {
  store?: DeviceStore;
  hub?: Hub;
  engine?: boolean;
  ask?: (question: { origin: string; code: string }, withdrawn: AbortSignal) => Promise<Decision>;
  relaySite?: string;
  relayAskWaitMs?: number;
  report?: Report;
  pageKey?: string;
  stop?: () => void;
  autostart?: () => Autostart;
}

export async function startHttpServer(options: Options, io: IO, deps: HttpDeps = {}): Promise<{ ok: true; server: HttpServer } | { ok: false; error: string }> {
  const host = options.host ?? "127.0.0.1";
  const token = io.env.NAVVIED_SERVE_TOKEN ?? randomBytes(24).toString("base64url");
  if (token.length < 16) return { ok: false, error: "NAVVIED_SERVE_TOKEN must be at least 16 characters" };
  const web = options.web ? resolve(options.web) : undefined;
  if (web && !(existsSync(web) && statSync(web).isDirectory())) return { ok: false, error: `--web "${web}" is not a directory` };

  const realWeb = web ? realpathSync(web) : "";
  const allowed = new Set<string>();
  for (const text of options.allowOrigins ?? []) {
    const origin = parseOrigin(text);
    if (!origin) return { ok: false, error: `--allow-origin "${text}" must be an origin such as https://navvied.com (no path, no wildcard)` };
    allowed.add(origin);
  }
  const report = deps.report ?? ((line: string) => { io.stderr.write(line); });
  const pages = servedPages({ env: io.env, engine: VERSION, fetch: io.fetch, logged: (line) => { report(`${line}\n`); }, ...(deps.pageKey ? { key: deps.pageKey } : {}) });
  const startsWithTheComputer = (): void => {
    if (!deps.autostart) return;
    const file = loadConfig(configPath(io.env, options.config));
    startWithTheComputer(file.ok ? file.value?.autostart : undefined, deps.autostart, report);
  };
  const store = deps.store ?? new DeviceStore(devicesPath(io.env));
  const hub = deps.hub ?? createHub(options, io, {
    ...(deps.engine ? { engine: true } : {}),
    ...(deps.stop ? { stop: deps.stop } : {}),
    devices: store,
    onSignedIn: async (account) => { await relay.join(account); startsWithTheComputer(); },
    onSignOut: async (account) => {
      relay.leave();
      await disconnectThisComputer(io.fetch, account, places.keyFile).catch((error: unknown) => { io.stderr.write(`navvied: this computer could not be removed from the account: ${whyOf(error)}\n`); });
    },
  });
  const directory = new DeviceDirectory(store);
  hub.serveDevices(directory);
  const pairing = createPairing({ store, allowed, ask: deps.ask ?? ((question, withdrawn) => hub.askAboutDevice(question, withdrawn)) });
  const relaySite = deps.relaySite ?? options.site ?? io.env.NAVVIED_WEB_URL ?? DEFAULT_SITE;
  let a2aRelay: A2aRelay | undefined;
  const places = { keyFile: computerKeyPath(io.env), accountFile: accountPath(io.env, options.config) };
  const relay = createRelayOwner(hub, store, directory, io, relaySite, places, () => runsInCloud(options, io.env), () => a2aRelay, deps.relayAskWaitMs);
  hub.serveLink(relay);

  const loopbackOnly = LOOPBACK.has(host);
  const hostOk = (req: Request): boolean => {
    const h = req.headers.get("host") ?? "";
    return !loopbackOnly || LOOPBACK.has(h.replace(/:\d+$/, ""));
  };
  const originOk = (req: Request): boolean => {
    const origin = req.headers.get("origin");
    if (!origin) return true;
    if (allowed.has(origin)) return true;
    try { return new URL(origin).host === req.headers.get("host"); } catch { return false; }
  };
  const cors = (req: Request): Record<string, string> => {
    const origin = req.headers.get("origin");
    return origin && allowed.has(origin) ? { "access-control-allow-origin": origin, "access-control-expose-headers": "x-navvied", vary: "Origin" } : {};
  };
  const KEY_PROTOCOL = "navvied-key.";
  const protocolKey = (req: Request): string | undefined => (req.headers.get("sec-websocket-protocol") ?? "").split(",").map((p) => p.trim()).find((p) => p.startsWith(KEY_PROTOCOL));
  const givenToken = (url: URL, req: Request): string => url.searchParams.get("token") ?? (bearerOf(req.headers.get("authorization")) || protocolKey(req)?.slice(KEY_PROTOCOL.length)) ?? "";
  const isApp = (url: URL, req: Request): boolean => same(givenToken(url, req), token);
  const authorised = (url: URL, req: Request): boolean => {
    const given = givenToken(url, req);
    return same(given, token) || (given.length > 0 && pairing.accepts(given));
  };
  const admission = (url: URL, req: Request): Admission => (isApp(url, req) ? APP : pairing.admission(givenToken(url, req)));
  const withWholeBody = async (req: Request): Promise<Request> => new Request(req.url, { method: req.method, headers: req.headers, body: await req.arrayBuffer() });
  const answerIfStillAllowed = async (caller: Admission, work: Promise<Response>): Promise<Response> => {
    const answer = await work;
    return caller.state() === "allowed" ? answer : reply("unauthorised\n", 401, "text/plain");
  };
  const reply = (body: ConstructorParameters<typeof Response>[0], status: number, type: string, extra: Record<string, string> = {}): Response =>
    new Response(body, { status, headers: { "content-type": type, ...SECURITY_HEADERS, ...extra } });

  const serveEmbedded = (pathname: string): Response => {
    let rel: string;
    try { rel = decodeURIComponent(pathname); } catch { return reply("bad request\n", 400, "text/plain"); }
    let key = rel === "/" ? "/index.html" : rel;
    let text = pages.file(key);
    if (text === undefined) {
      if (extname(rel)) return reply("not found\n", 404, "text/plain");
      key = "/index.html";
      text = pages.file(key) ?? "";
    }
    const body: string | Uint8Array<ArrayBuffer> = text.startsWith("base64:") ? new Uint8Array(Buffer.from(text.slice(7), "base64")) : text;
    return reply(body, 200, TYPES[extname(key)] ?? "application/octet-stream", { "cache-control": assetCaching(key) });
  };

  const servePage = (url: URL, req: Request, port: number): Response => {
    const cookie = `${PAGE_COOKIE}-${port}`;
    const kept = new RegExp(`(?:^|;\\s*)${cookie}=([^;]+)`).exec(req.headers.get("cookie") ?? "")?.[1];
    if (!authorised(url, req) && !(kept !== undefined && same(kept, token))) return reply("unauthorised\n", 401, "text/plain");
    const page = serveFile(url.pathname);
    if (isApp(url, req)) page.headers.append("set-cookie", `${cookie}=${token}; Path=/; HttpOnly; SameSite=Strict`);
    return page;
  };
  const serveFile = (pathname: string): Response => {
    if (!web) return serveEmbedded(pathname);
    let rel: string;
    try { rel = normalize(decodeURIComponent(pathname)); } catch { return reply("bad request\n", 400, "text/plain"); }
    let file = join(web, rel === sep || rel === "." ? "index.html" : rel);
    if (file !== web && !file.startsWith(web + sep)) return reply("not found\n", 404, "text/plain");
    if (!existsSync(file) || statSync(file).isDirectory()) {
      if (extname(rel)) return reply("not found\n", 404, "text/plain");
      file = join(web, "index.html");
      if (!existsSync(file)) return reply("not found\n", 404, "text/plain");
    }
    const real = realpathSync(file);
    if (real !== realWeb && !real.startsWith(realWeb + sep)) return reply("not found\n", 404, "text/plain");
    return reply(Bun.file(file), 200, TYPES[extname(file)] ?? "application/octet-stream", { "cache-control": assetCaching(rel.replaceAll(sep, "/")) });
  };

  const json = (value: unknown, status: number, req: Request): Response => reply(JSON.stringify(value), status, "application/json", { "cache-control": "no-store", ...cors(req) });
  const configFile = configPath(io.env, options.config);

  const setup = async (req: Request, url: URL): Promise<Response> => {
    if (url.pathname === "/api/setup" && req.method === "GET") {
      const file = loadConfig(configFile);
      return json(await discover(io, file.ok ? file.value : null), 200, req);
    }
    if (req.method !== "POST") return reply("method not allowed\n", 405, "text/plain", cors(req));
    if (Number(req.headers.get("content-length") ?? 0) > 65_536) return reply("too big\n", 413, "text/plain", cors(req));
    let body: Record<string, unknown>;
    try { body = (await req.json()) as Record<string, unknown>; } catch { return json({ ok: false, error: "send a JSON object" }, 400, req); }
    if (typeof body !== "object" || body === null) return json({ ok: false, error: "send a JSON object" }, 400, req);
    const text = (k: string): string | undefined => (typeof body[k] === "string" && body[k] ? (body[k] as string) : undefined);

    if (url.pathname === "/api/setup/test") {
      const api = text("api");
      return json(await listModels(io.fetch, { baseUrl: text("baseUrl") ?? "", ...(text("apiKey") ? { apiKey: text("apiKey")! } : {}), ...(api === "chat" || api === "messages" || api === "responses" || api === "ollama" ? { api } : {}) }), 200, req);
    }
    if (url.pathname === "/api/setup/save") {
      if (!isApp(url, req) && createsLastingAccess({ cmd: "endpoint.save", name: "", baseUrl: "", api: "auto", models: [] })) return json({ ok: false, error: KEPT_HERE_SAID }, 403, req);
      const saved = await saveModel(configFile, { ...(text("name") ? { name: text("name")! } : {}), baseUrl: text("baseUrl") ?? "", model: text("model") ?? "", ...(text("api") ? { api: text("api")! } : {}), ...(text("apiKey") ? { apiKey: text("apiKey")! } : {}), ...(typeof body.window === "number" ? { window: body.window } : {}), ...(typeof body.makeDefault === "boolean" ? { makeDefault: body.makeDefault } : {}) }, io.fetch);
      if (!saved.ok) return json({ ok: false, error: saved.error }, 400, req);
      const restarted = hub.restart();
      return json({ ok: true, name: saved.value.name, connected: restarted.ok, ...(restarted.ok ? {} : { error: restarted.error }) }, 200, req);
    }
    if (url.pathname === "/api/setup/use") {
      const used = useModel(configFile, text("name") ?? "");
      if (!used.ok) return json({ ok: false, error: used.error }, 404, req);
      const restarted = hub.restart();
      return json({ ok: true, name: used.value.name, connected: restarted.ok, ...(restarted.ok ? {} : { error: restarted.error }) }, 200, req);
    }
    return reply("not found\n", 404, "text/plain", cors(req));
  };

  const siteDeps = { fetch: io.fetch, account: () => readAccount(accountPath(io.env, options.config)), site: io.env.NAVVIED_SERVER ?? DEFAULT_SERVER, inCloud: () => runsInCloud(options, io.env),
    here: () => savedComputerId(places.keyFile) };
  type Socket = { since: number | typeof FROM_NOW; instance?: string; open?: string; isApp: boolean; admission: Admission; unwatch?: () => void; leave?: () => void; window?: Attached; cloud?: { target: string; headers: Record<string, string> }; tunnel?: Tunnel };
  const route = async (incoming: Request, srv: Bun.Server<Socket>): Promise<Response | undefined> => {
    let req = incoming;
    const url = new URL(req.url);
    if (!hostOk(req)) return reply("forbidden\n", 403, "text/plain");
    if (url.pathname === MCP_PATH) {
      srv.timeout(req, 0);
      return hub.programTools.serve(req, srv.requestIP(req)?.address);
    }
    if (req.body && !isApp(url, req) && authorised(url, req)) req = await withWholeBody(req);
    if (url.pathname === "/ws") {
      if (!authorised(url, req)) return reply("unauthorised\n", 401, "text/plain");
      if (!originOk(req)) return reply("forbidden\n", 403, "text/plain");
      const asked = url.searchParams.get("since"), since = asked === FROM_NOW ? FROM_NOW : Number(asked);
      const instance = url.searchParams.get("instance") ?? undefined;
      const open = url.searchParams.get("open") ?? undefined;
      const chosen = protocolKey(req);
      return srv.upgrade(req, { data: { since: since === FROM_NOW || (Number.isFinite(since) && since > 0) ? since : 0, ...(instance ? { instance } : {}), ...(open ? { open } : {}), isApp: isApp(url, req), admission: admission(url, req) }, ...(chosen ? { headers: { "sec-websocket-protocol": chosen } } : {}) }) ? undefined : reply("expected a WebSocket\n", 426, "text/plain");
    }
    if (url.pathname === SESSION_PATH || url.pathname === RELAY_PATH) {
      if (!originOk(req)) return reply("forbidden\n", 403, "text/plain");
      if (!authorised(url, req)) return reply("unauthorised\n", 401, "text/plain");
      if (url.pathname === SESSION_PATH && !isApp(url, req)) return reply("forbidden\n", 403, "text/plain");
      const to = url.pathname === RELAY_PATH
        ? relayTarget({ inCloud: siteDeps.inCloud, site: relaySite, relayUrl: () => io.env.NAVVIED_RELAY_URL ?? relayUrlFor(siteDeps.account()?.server ?? relaySite) })
        : sessionTarget(siteDeps, url);
      if (!to.ok) return reply(JSON.stringify({ error: to.error }), to.status, "application/json");
      const chosen = protocolKey(req);
      return srv.upgrade(req, { data: { since: 0, isApp: false, admission: admission(url, req), cloud: to }, ...(chosen ? { headers: { "sec-websocket-protocol": chosen } } : {}) }) ? undefined : reply("expected a WebSocket\n", 426, "text/plain");
    }
    if (req.method === "OPTIONS") {
      const origin = req.headers.get("origin");
      if (!origin || !allowed.has(origin)) return reply("forbidden\n", 403, "text/plain");
      return reply(null, 204, "text/plain", { ...cors(req), "access-control-allow-methods": "GET, POST, DELETE", "access-control-allow-headers": "authorization, content-type", "access-control-max-age": "600", ...(req.headers.get("access-control-request-private-network") === "true" ? { "access-control-allow-private-network": "true" } : {}) });
    }
    const throughHere = /^\/model\/([A-Za-z0-9-]{8,64})(\/.*)$/.exec(url.pathname);
    if (throughHere) {
      const gate = hub.modelGate(throughHere[1]!);
      if (!gate || req.headers.get("origin")) return reply("forbidden\n", 403, "text/plain");
      const upstream = await fetch(`${gate.base}${throughHere[2]}${url.search}`, { method: req.method, headers: { "content-type": req.headers.get("content-type") ?? "application/json", accept: req.headers.get("accept") ?? "*/*", ...gate.headers }, ...(req.method === "GET" || req.method === "HEAD" ? {} : { body: await req.arrayBuffer() }) });
      return new Response(upstream.body, { status: upstream.status, headers: { "content-type": upstream.headers.get("content-type") ?? "application/json", "cache-control": "no-store" } });
    }
    const askedForSsh = /^\/api\/askpass\/([A-Za-z0-9-]{8,64})$/.exec(url.pathname);
    if (askedForSsh && req.method === "POST") {
      if (req.headers.get("origin")) return reply("forbidden\n", 403, "text/plain");
      const answer = await hub.askpass(askedForSsh[1]!, (await req.text()).slice(0, MOST_PROMPT_CHARS));
      return answer === undefined ? reply("no\n", 403, "text/plain") : reply(answer, 200, "text/plain", { "cache-control": "no-store" });
    }
    if (url.pathname === "/api/pair" && req.method === "POST") {
      if (!hostOk(req)) return reply("forbidden\n", 403, "text/plain");
      const asked = pairing.request(req.headers.get("origin"));
      if (!asked.ok) return reply(asked.status === 429 ? "try again in a moment\n" : "forbidden\n", asked.status, "text/plain", cors(req));
      return reply(JSON.stringify({ id: asked.id, code: asked.code, expiresIn: asked.expiresIn }), 200, "application/json", { "cache-control": "no-store", ...cors(req) });
    }
    const withdrawn = /^\/api\/pair\/([A-Za-z0-9_-]{8,64})$/.exec(url.pathname);
    if (withdrawn && req.method === "DELETE") {
      return pairing.withdraw(withdrawn[1]!, req.headers.get("origin")) ? reply(null, 204, "text/plain", cors(req)) : reply("not found\n", 404, "text/plain", cors(req));
    }
    const followed = /^\/api\/pair\/([A-Za-z0-9_-]{8,64})\/stream$/.exec(url.pathname);
    if (followed && req.method === "GET") {
      const follow = pairing.follow(followed[1]!, req.headers.get("origin"));
      if (!follow) return reply("not found\n", 404, "text/plain", cors(req));
      srv.timeout(req, 0);
      return pairStream(follow, req.signal, { ...SECURITY_HEADERS, ...cors(req) });
    }
    const revoked = /^\/api\/devices\/([A-Za-z0-9_-]{1,64})$/.exec(url.pathname);
    if (revoked && req.method === "DELETE") {
      if (!originOk(req)) return reply("forbidden\n", 403, "text/plain");
      if (!authorised(url, req)) return reply("unauthorised\n", 401, "text/plain", cors(req));
      if (!mayRemove(revoked[1]!)) return reply("forbidden\n", 403, "text/plain", cors(req));
      return store.remove(revoked[1]!) ? reply(null, 204, "text/plain", cors(req)) : reply("not found\n", 404, "text/plain", cors(req));
    }
    if (isSitePath(url.pathname)) {
      if (!originOk(req)) return reply("forbidden\n", 403, "text/plain");
      if (!authorised(url, req)) return reply("unauthorised\n", 401, "text/plain");
      if (!isApp(url, req)) return reply("forbidden\n", 403, "text/plain", cors(req));
      return (await siteProxy(siteDeps, req, url))!;
    }
    if (url.pathname.startsWith("/api/setup")) {
      if (!originOk(req)) return reply("forbidden\n", 403, "text/plain");
      if (!authorised(url, req)) return reply("unauthorised\n", 401, "text/plain", cors(req));
      return answerIfStillAllowed(admission(url, req), setup(req, url));
    }
    if (url.pathname === "/api/info") {
      if (!originOk(req)) return reply("forbidden\n", 403, "text/plain");
      if (!authorised(url, req)) return reply("unauthorised\n", 401, "text/plain", cors(req));
      const { cwd, ...told } = hub.info();
        return reply(JSON.stringify({ version: VERSION, ...told, ...(isApp(url, req) ? { cwd } : {}) }), 200, "application/json", { "cache-control": "no-store", ...cors(req) });
    }
    if (req.method !== "GET" && req.method !== "HEAD") return reply("method not allowed\n", 405, "text/plain");
    return servePage(url, req, srv.port ?? 0);
  };

  const server = Bun.serve<Socket>({
    port: options.port ?? 8787,
    hostname: host,
    maxRequestBodySize: MAX_FRAME,
    async fetch(incoming, srv) {
      try { return await route(incoming, srv); } catch (failure) {
        return failure instanceof NotSaved ? json({ error: failure.message }, 503, incoming) : failedRequest(failure, incoming, report);
      }
    },
    websocket: {
      maxPayloadLength: MAX_FRAME,
      sendPings: true,
      idleTimeout: 120,
      open(ws) {
        const refuse = (state: "removed" | "unknown"): void => ws.close(CLOSE[state].code, CLOSE[state].reason);
        const send = (data: Parameters<typeof ws.send>[0]): void => { const state = ws.data.admission.state(); if (state === "allowed") ws.send(data); else refuse(state); };
        if (ws.data.cloud) ws.data.tunnel = tunnel(ws.data.cloud, { send, close: (code, reason) => ws.close(code, reason) });
        else {
          ws.data.window = hub.attach({ send, ...(ws.data.admission.grant ? { grant: ws.data.admission.grant } : {}), ...(ws.data.isApp ? { owner: true as const } : {}) }, ws.data.since, ws.data.instance, ws.data.open);
        }
        const grant = ws.data.admission.grant;
        if (!grant) return;
        ws.data.leave = store.visit(grant.id);
        ws.data.unwatch = grant.whenRevoked(() => refuse("removed"));
      },
      message(ws, frame) {
        const state = ws.data.admission.state();
        if (state !== "allowed") { ws.close(CLOSE[state].code, CLOSE[state].reason); return; }
        if (ws.data.tunnel) { ws.data.tunnel.message(frame); return; }
        if (typeof frame !== "string") { ws.send(JSON.stringify({ ev: "error", msg: "bad command: send text frames" })); return; }
        ws.data.window?.command(frame);
      },
      close(ws) { ws.data.unwatch?.(); ws.data.leave?.(); ws.data.tunnel?.close(); ws.data.window?.detach(); },
    },
  });
  const ownMachine = LOOPBACK_BINDS.get(host);
  hub.listening(`http://127.0.0.1:${server.port}`);
  hub.serveWeb((asked) => {
    const site = parseOrigin(asked ?? options.site ?? io.env.NAVVIED_WEB_URL ?? DEFAULT_SITE);
    if (!site) return { error: "--site must be a web address such as https://navvied.com" };
    allowed.add(site);
    return { site, link: connectLink(site, `http://127.0.0.1:${server.port}`, token) };
  });
  if (ownMachine) hub.programTools.listening(`http://${ownMachine}:${server.port}`);

  const shown = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  return {
    ok: true,
    server: {
      connected: () => hub.connected(),
      url: `http://${shown.includes(":") ? `[${shown}]` : shown}:${server.port}/?token=${token}`,
      port: server.port ?? 0,
      token,
      a2a(next) { a2aRelay?.stop(); a2aRelay = next; relay.a2aChanged(); },
      async stop() {
        a2aRelay?.stop();
        relay.stop();
        hub.programTools.stopped();
        await server.stop(true);
        if (!deps.hub) await hub.stop();
      },
    },
  };
}
