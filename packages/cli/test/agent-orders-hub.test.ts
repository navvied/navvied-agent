import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { EngineEvent } from "@navvied/protocol";
import { createHub } from "../src/commands/hub.ts";
import { configPath } from "../src/config.ts";
import { DESK_WORDS } from "../src/desk-words.ts";
import { endHub, fakeIO, remove, tempDir, until, isStray, refuseStray } from "./helpers.ts";

const dirs: string[] = [], stops: (() => void)[] = [];
afterAll(() => { stops.forEach((stop) => { stop(); }); dirs.forEach(remove); });

type Ev = EngineEvent & { [k: string]: any };
interface Said { role: string; content: string; tool_calls?: unknown[] }
interface Reply { text?: string; call?: [string, object]; held?: boolean }
type Mind = (heard: string, all: Said[]) => Reply;

const line = (x: unknown): string => `data: ${JSON.stringify(x)}\n\n`;
function model(minds: Record<string, Mind>) {
  let letGo = (): void => undefined, calls = 0;
  const gate = new Promise<void>((done) => { letGo = done; }), seen: { who: string; messages: Said[] }[] = [];
  const server = Bun.serve({
    port: 0, idleTimeout: 0,
    async fetch(req) {
      if (isStray(req)) return refuseStray();
      const { messages } = await req.json() as { messages: Said[] }, all = JSON.stringify(messages), who = Object.keys(minds).find((name) => all.includes(`You are ${name}.`)) ?? "Ann";
      seen.push({ who, messages });
      const heard = messages.filter((m) => m.role !== "system" && String(m.content).replace(/<navvied-note>[\s\S]*?<\/navvied-note>/g, "").trim() !== ""), reply: Reply = (minds[who] ?? ((): Reply => ({ text: "" })))(String(heard.at(-1)?.content ?? ""), messages);
      const body = new ReadableStream({ async start(c) {
        const put = (x: unknown): void => { c.enqueue(new TextEncoder().encode(line(x))); };
        try {
          if (reply.text !== undefined) put({ choices: [{ delta: { content: reply.text } }] });
          if (reply.held) await Promise.race([gate, new Promise((gone) => { req.signal.addEventListener("abort", gone, { once: true }); })]);
          if (reply.call) put({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${++calls}`, type: "function", function: { name: reply.call[0], arguments: JSON.stringify(reply.call[1]) } }] } }] });
          put({ choices: [{ delta: {}, finish_reason: reply.call ? "tool_calls" : "stop" }] });
          c.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
          c.close();
        } catch { return; }
      } });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  });
  stops.push(() => { letGo(); void server.stop(true); });
  return { url: `http://127.0.0.1:${server.port}/v1`, seen, letGo: () => { letGo(); }, heardBy: (who: string): string => JSON.stringify(seen.filter((s) => s.who === who).at(-1)?.messages ?? []) };
}

async function open(minds: Record<string, Mind>, mode = "auto") {
  const m = model(minds), state = tempDir(), work = tempDir();
  dirs.push(state, work);
  const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: m.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
  mkdirSync(dirname(configPath(env)), { recursive: true });
  writeFileSync(configPath(env), JSON.stringify({ models: {} }), { mode: 0o600 });
  const hub = createHub({ json: false, yes: false, thinking: false, cwd: work, mode } as never, fakeIO({ env }).io, { watch: false }), got: Ev[] = [];
  const window = hub.attach({ owner: true, send: (l) => { got.push(JSON.parse(String(l)) as Ev); } }, 0);
  const send = (cmd: object): void => { window.command(JSON.stringify(cmd)); };
  const names = Object.keys(minds).filter((n) => n !== "Ann"), ids = new Map<string, string>();
  for (const name of names) {
    send({ cmd: "agent.save", name, soul: `You are ${name}.`, folder: work });
    await until(() => got.some((e) => e.ev === "agents" && e.items.some((a: { name: string }) => a.name === name)));
    ids.set(name, (got.findLast((e) => e.ev === "agents")!.items as { id: string; name: string }[]).find((a) => a.name === name)!.id);
  }
  const said = (): string => got.filter((e) => e.ev === "text" && e.bg === undefined).map((e) => e.text).join("");
  return { m, work, hub, got, send, ids, said };
}
const agents = (r: object): Reply => ({ call: ["Agents", r] });

describe("orders between agents, through the real engines", () => {
  test("a part handed on, a question back and a joined question: the person's agent hears the finished result once", async () => {
    const h = await open({
      Ann: (heard) => (heard.includes("person asks") ? agents({ action: "message", to: "Bob", text: "fix the footer" }) : heard.includes("Which footer?") ? { text: "The blue one." } : heard.includes("Footer fixed") ? { text: "ANN-HAS-IT" } : { text: "Bob does it." }),
      Bob: (heard) => (heard.includes("fix the footer") ? agents({ action: "message", to: "person asks", text: "Which footer?" }) : heard.includes("The blue one") ? agents({ action: "message", to: "Cid", text: "check the link" }) : heard.includes("link is fine") ? { text: "Footer fixed." } : { text: "I wait." }),
      Cid: () => ({ text: "The link is fine." }),
    });
    h.send({ cmd: "prompt", text: "person asks", qid: "p1" });
    await until(() => h.said().includes("ANN-HAS-IT"));
    expect(h.m.heardBy("Ann").split("Footer fixed.")).toHaveLength(2);
    expect(h.m.heardBy("Ann")).toMatch(/(?:I wait\.\\n\\n)*Footer fixed\./);
    await endHub(h.hub);
  }, 60_000);

  test("the person's Stop ends what was handed on, two agents down, and nothing comes back", async () => {
    const h = await open({
      Ann: (heard) => (heard.includes("person asks") ? agents({ action: "message", to: "Bob", text: "build the page" }) : heard.includes("Sent to") ? { text: "x", held: true } : { text: "ANN-WOKE" }),
      Bob: (heard) => (heard.includes("build the page") ? agents({ action: "message", to: "Cid", text: "draw the logo" }) : { text: "y", held: true }),
      Cid: () => ({ text: "z", held: true }),
    });
    h.send({ cmd: "prompt", text: "person asks", qid: "p1" });
    await until(() => ["Ann", "Bob"].every((who) => h.m.seen.filter((s) => s.who === who).length === 2) && h.m.seen.some((s) => s.who === "Cid"));
    h.send({ cmd: "cancel" });
    const idle = (): boolean => { const last = new Map<string, boolean>(); for (const e of h.got) if (e.ev === "agent") last.set(e.item.name, e.item.busy); return last.get("Bob") === false && last.get("Cid") === false; };
    await until(idle);
    h.m.letGo();
    h.send({ cmd: "prompt", text: "and now?", qid: "p2" });
    await until(() => h.said().includes("ANN-WOKE"));
    expect(h.m.heardBy("Ann")).not.toContain("agent-message from=");
    await endHub(h.hub);
  }, 60_000);

  test("an agent that waits for the person's approval says so to the one who asked, who tells the person; once allowed the answer follows", async () => {
    const h = await open({
      Ann: (heard) => (heard.includes("person asks") ? agents({ action: "message", to: "Bob", text: "make the file" }) : heard.includes("I wait for the person") ? { text: "BOB-NEEDS-YOU" } : heard.includes("It is made") ? { text: "ANN-HAS-IT" } : { text: "Bob does it." }),
      Bob: (heard) => (heard.includes("make the file") ? { call: ["Bash", { command: "touch made-it" }] } : { text: "It is made." }),
    }, "ask");
    h.send({ cmd: "prompt", text: "person asks", qid: "p1" });
    await until(() => h.said().includes("BOB-NEEDS-YOU"));
    expect(existsSync(join(h.work, "made-it"))).toBe(false);
    expect(h.got.findLast((e) => e.ev === "agent" && e.item.name === "Bob")!.item.doing).toBe("waits for the person's approval");
    h.send({ cmd: "load", id: h.ids.get("Bob") });
    await until(() => h.got.some((e) => e.ev === "approval" && e.bg === undefined));
    h.send({ cmd: "approve", id: h.got.findLast((e) => e.ev === "approval")!.id, optionId: "allow" });
    await until(() => h.m.heardBy("Ann").includes("It is made."));
    expect(existsSync(join(h.work, "made-it"))).toBe(true);
    await endHub(h.hub);
  }, 60_000);

  test("one that is deleted while it works is told to the one who waits", async () => {
    const h = await open({
      Ann: (heard) => (heard.includes("person asks") ? agents({ action: "message", to: "Bob", text: "build it" }) : heard.includes(DESK_WORDS.gone) ? { text: "BOB-IS-GONE" } : { text: "Bob does it." }),
      Bob: (heard) => (heard.includes("build it") ? agents({ action: "message", to: "Cid", text: "draw" }) : { text: "I wait for Cid." }),
      Cid: () => ({ text: "z", held: true }),
    });
    h.send({ cmd: "prompt", text: "person asks", qid: "p1" });
    await until(() => h.m.seen.some((s) => s.who === "Cid") && h.got.some((e) => e.ev === "agent" && e.item.name === "Bob" && e.item.doing === "waits for Cid" && !e.item.busy));
    h.send({ cmd: "remove", id: h.ids.get("Bob") });
    await until(() => h.said().includes("BOB-IS-GONE"));
    await endHub(h.hub);
  }, 60_000);
});
