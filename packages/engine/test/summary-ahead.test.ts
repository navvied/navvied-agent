import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSessionStore } from "../src/index.ts";
import { HOOK_MS, cleanupAll, prompt, rig, until, wait } from "./helpers.ts";

afterAll(cleanupAll, HOOK_MS);

const words = (seed: number, n = 160): string => Array.from({ length: n }, (_, k) => `${seed}w${k * 7}`).join(" ");
const HOSTED = "api.example.com", AT_HOME = "192.168.1.20:8080", PAUSE = 20;

function long(host: string, summarise: (n: number, signal?: AbortSignal) => Promise<string> = async (n) => `SUMMARY ${n}`, extra: object = {}) {
  const r = rig((_req, n) => ({ text: `answer ${n} ${words(n)}` }), { window: 4_000, summaryPauseMs: PAUSE, ...extra });
  let made = 0;
  r.provider.host = host;
  r.provider.complete = (_system, _user, signal) => summarise(++made, signal);
  const ask = (i: number) => r.turn(prompt(`question ${i} ${words(i + 100)}`));
  const until70 = async (): Promise<number> => { for (let i = 0; ; i++) { const t = await ask(i); const u = t.findLast((e) => e.ev === "usage"); if (u?.ev === "usage" && u.ctx > 4_000 * 0.7) return i + 1; } };
  return { r, ask, until70, made: () => made };
}

describe("a summary made before it is needed", () => {
  test("nothing changes while it is made; when room is needed it is there at once, and what came after it stays word for word", async () => {
    let held = false;
    const { r, ask, until70, made } = long(AT_HOME, async (n) => { if (held) throw new Error("asked again although one was ready"); return `SUMMARY ${n}`; });
    let i = await until70();
    await until(() => made() === 1);
    await wait(5);
    held = true;
    expect(r.of("summarized")).toHaveLength(0);
    expect(r.of("phase")).toHaveLength(0);
    while (!r.of("summarized").length) await ask(i++);
    const sent = JSON.stringify(r.provider.requests.at(-1)!.messages);
    expect(sent).toContain("SUMMARY 1");
    expect(sent).toContain(`question ${i - 1} `);
    expect(sent).toContain(`question ${i - 2} `);
    expect(sent).not.toContain("question 0 ");
    expect(r.of("error")).toHaveLength(0);
    r.cleanup();
  });

  test("a model at home never works on it while the person waits: a new message gives it up at once, and the talk goes on", async () => {
    let gaveUp = 0;
    const { r, ask, until70, made } = long(AT_HOME, (n, signal) => (n > 1 ? Promise.resolve("LATER") : new Promise((_, no) => signal!.addEventListener("abort", () => { gaveUp++; no(new DOMException("aborted", "AbortError")); }))));
    const i = await until70();
    await until(() => made() === 1);
    expect((await ask(i)).at(-1)).toEqual({ ev: "done", stop: "end_turn" });
    expect(gaveUp).toBe(1);
    expect(r.of("error")).toHaveLength(0);
    r.cleanup();
  });

  test("a hosted model goes on with it beside the turn, and one still being made is waited for, not made twice", async () => {
    let ready: (s: string) => void = () => undefined;
    const { r, ask, until70, made } = long(HOSTED, () => new Promise((yes) => { ready = yes; }));
    let i = await until70();
    await until(() => made() === 1);
    let waiting: Promise<unknown> | undefined;
    while (!r.of("phase").length) { waiting = ask(i++); await Promise.race([waiting, until(() => r.of("phase").length > 0)]); }
    ready("ONE SUMMARY");
    await waiting;
    expect(made()).toBe(1);
    expect(JSON.stringify(r.provider.requests.at(-1)!.messages)).toContain("ONE SUMMARY");
    r.cleanup();
  });

  test("one that failed is said nowhere, and room is made as before", async () => {
    const { r, ask, until70, made } = long(AT_HOME, async (n) => { if (n === 1) throw Object.assign(new Error("model is down"), { status: 400 }); return "SECOND"; });
    let i = await until70();
    await until(() => made() === 1);
    await wait(5);
    expect(r.of("error")).toHaveLength(0);
    while (!r.of("summarized").length) await ask(i++);
    expect(JSON.stringify(r.provider.requests.at(-1)!.messages)).toContain("SECOND");
    r.cleanup();
  });

  test("one that is ready is there after the program was closed and opened again, and is gone once it was used", async () => {
    const dir = mkdtempSync(join(tmpdir(), "navvied-ahead-"));
    try {
      const first = long(AT_HOME, undefined, { store: new FileSessionStore(dir) });
      let i = await first.until70();
      const id = first.r.engine.sessionId, state = () => new FileSessionStore(dir).state(id);
      await until(() => state()?.summary !== undefined);
      expect(state()!.summary!.text).toBe("SUMMARY 1");
      first.r.cleanup();
      const again = long(AT_HOME, () => Promise.reject(new Error("asked again although one was ready")), { store: new FileSessionStore(dir), sessionId: id });
      while (!again.r.of("summarized").length) await again.ask(i++);
      expect(JSON.stringify(again.r.provider.requests.at(-1)!.messages)).toContain("SUMMARY 1");
      expect(again.made()).toBe(0);
      expect(state()?.summary).toBeUndefined();
      again.r.cleanup();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("a short talk, and a program that closes, ask for none", async () => {
    const short = long(AT_HOME);
    await short.ask(0);
    await wait(PAUSE * 3);
    expect(short.made()).toBe(0);
    short.r.cleanup();
    const closed = long(AT_HOME);
    await closed.until70();
    closed.r.engine.close();
    await wait(PAUSE * 3);
    expect(closed.made()).toBe(0);
    closed.r.cleanup();
  });
});
