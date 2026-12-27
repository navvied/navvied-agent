import { expect, test } from "bun:test";
import { RESTARTING_CODE, tunnel } from "../src/index.ts";

const upstreamThat = (onOpen: (ws: { send(d: string): void; close(code?: number, reason?: string): void }) => void, heard: string[] = [], onHeard: () => void = () => {}) => Bun.serve<{ header: string }>({
  port: 0, hostname: "127.0.0.1",
  fetch(req, srv) { return srv.upgrade(req, { data: { header: req.headers.get("x-asked") ?? "" } }) ? undefined : new Response("no", { status: 426 }); },
  websocket: { open(ws) { heard.push(`header ${ws.data.header}`); onOpen(ws); }, message(_ws, m) { heard.push(String(m)); onHeard(); } },
});

test("a server restarting for a deploy closes the far side as restarting, and the page is told exactly that", async () => {
  const server = upstreamThat((ws) => { ws.send("hello"); ws.close(RESTARTING_CODE, "restarting"); });
  const sent: string[] = [];
  const closed = Promise.withResolvers<{ code?: number; reason?: string }>();
  tunnel({ target: `ws://127.0.0.1:${server.port}/`, headers: {} }, { send: (d) => { sent.push(String(d)); }, close: (code, reason) => closed.resolve({ code, reason }) });
  expect(await closed.promise).toEqual({ code: RESTARTING_CODE, reason: "restarting" });
  expect(sent).toEqual(["hello"]);
  void server.stop(true);
});

test("what the page says before the far side is open is kept and sent in order, with the headers it was given", async () => {
  const heard: string[] = [];
  const got = Promise.withResolvers<void>();
  const server = upstreamThat(() => {}, heard, () => { if (heard.length === 3) got.resolve(); });
  const pipe = tunnel({ target: `ws://127.0.0.1:${server.port}/`, headers: { "x-asked": "yes" } }, { send: () => {}, close: () => {} });
  pipe.message("one");
  pipe.message("two");
  await got.promise;
  expect(heard).toEqual(["header yes", "one", "two"]);
  pipe.close();
  void server.stop(true);
});

test("a far side that cannot be reached is a server that could not be reached, never a silent end", async () => {
  const server = upstreamThat(() => {});
  const port = server.port;
  await server.stop(true);
  const closed = Promise.withResolvers<{ code?: number; reason?: string }>();
  tunnel({ target: `ws://127.0.0.1:${port}/`, headers: {} }, { send: () => {}, close: (code, reason) => closed.resolve({ code, reason }) });
  expect((await closed.promise).code).toBe(1011);
});
