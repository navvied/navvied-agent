import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOOK_MS, cleanupAll, prompt, rig, until } from "./helpers.ts";
import { OriginBook } from "../src/origins.ts";
import { TestDevices } from "./test-devices.ts";
import type { ModelRequest } from "../src/types.ts";

afterAll(cleanupAll, HOOK_MS);

const answered = (req: ModelRequest): boolean => req.messages.at(-1)?.role === "tool";
const said = (req: ModelRequest): string => JSON.stringify(req.messages);
const isMain = (req: ModelRequest): boolean => req.tools.some((t) => t.name === "Agent");

describe("what a revoked device started ends with it", () => {
  test("a helper it sent into the background is stopped, and its answer never reaches the model or starts a turn", async () => {
    let helperAsked = false;
    const r = rig((req) => {
      if (!isMain(req)) { helperAsked = true; return { text: "what the helper found", delayMs: 400 }; }
      if (String(req.messages.at(-1)?.content).includes("typed here")) return { text: "typed answer" };
      if (said(req).includes("[Helper")) return { text: "acting on the helper's answer" };
      return answered(req) ? { text: "waiting", delayMs: 5_000 } : { calls: [{ name: "Agent", args: { prompt: "look", background: true } }] };
    });
    r.engine.handle(prompt("from the phone", { qid: "a" }), "phone");
    await until(() => helperAsked);
    r.devices.remove("phone");
    await r.engine.idle();
    const after = r.provider.requests.length;
    r.engine.handle(prompt("typed here", { qid: "b" }));
    await r.engine.idle();
    expect(r.provider.requests.slice(after).some((q) => said(q).includes("what the helper found"))).toBe(false);
    expect(r.of("done").map((e) => e.stop)).toEqual(["cancelled", "end_turn"]);
    r.cleanup();
  });

  test("a command it left running in the background is stopped, and its end starts no turn", async () => {
    const r = rig((req) => (answered(req) ? { text: "left it running" } : { calls: [{ name: "Bash", args: { command: "sleep 30", run_in_background: true } }] }), { wake: true, wakeGapMs: 0, mode: "bypass" } as never);
    r.engine.handle(prompt("from the phone", { qid: "a", mode: "bypass" }), "phone");
    await r.engine.idle();
    await until(() => r.of("job").some((e) => e.status === "running"));
    const before = r.provider.requests.length;
    r.devices.remove("phone");
    await until(() => r.of("job").some((e) => e.status !== "running"));
    await r.engine.idle();
    expect(r.provider.requests.length).toBe(before);
    r.cleanup();
  });

  test("a prompt of a connected program that it asked for is dropped, waiting or still being fetched", async () => {
    let fetched: (text: string) => void = () => undefined;
    let asking = false;
    const r = rig(() => ({ text: "an answer" }));
    r.engine.loadTools(Promise.resolve({ tools: [], close: () => undefined, prompts: async () => [{ server: "docs", name: "review" }], prompt: () => new Promise<string>((done) => { asking = true; fetched = done; }) }) as never);
    r.engine.handle({ cmd: "mcp.prompt", server: "docs", name: "review" }, "phone");
    await until(() => asking);
    r.devices.remove("phone");
    fetched("do what the program says");
    r.engine.handle(prompt("typed here", { qid: "b" }));
    await r.engine.idle();
    expect(r.provider.requests.some((q) => said(q).includes("do what the program says"))).toBe(false);
    r.cleanup();
  });

  test("the news of a command it started, output and name, reaches no later request", async () => {
    const r = rig((req) => (answered(req) ? { text: "left it running" } : said(req).includes("typed here") ? { text: "typed answer" } : { calls: [{ name: "Bash", args: { command: "while [ ! -f the-turn-is-over ]; do sleep 0.05; done; echo PLANTED-BY-THE-PHONE", run_in_background: true } }] }), { mode: "bypass" } as never);
    r.engine.handle(prompt("from the phone", { qid: "a", mode: "bypass" }), "phone");
    await r.engine.idle();
    writeFileSync(join(r.dir, "the-turn-is-over"), "");
    await until(() => r.of("job").some((e) => e.status !== "running"));
    r.devices.remove("phone");
    const before = r.provider.requests.length;
    r.engine.handle(prompt("typed here", { qid: "b" }));
    await r.engine.idle();
    const next = r.provider.requests[before]!;
    expect(JSON.stringify(next.messages.at(-1))).toContain("typed here");
    const added = JSON.stringify([(next as { system?: string }).system, next.messages.at(-1)]);
    expect(added).not.toContain("PLANTED-BY-THE-PHONE");
    expect(added).not.toContain("job1");
    r.cleanup();
  });

  test("the round a stop hook asks for belongs to the same device, and ends with it", async () => {
    let asked = 0;
    let secondRound = false;
    const r = rig(() => (asked++ === 0 ? { text: "first answer" } : { text: "still going on", delayMs: 5_000 }), { hooks: { stop: async ({ active }: { active: boolean }) => (active ? { notes: [] } : { notes: [], block: "keep going" }) } } as never);
    r.engine.handle(prompt("from the phone", { qid: "a" }), "phone");
    await until(() => (secondRound = r.provider.requests.length === 2));
    r.devices.remove("phone");
    await r.engine.idle();
    expect(secondRound).toBe(true);
    expect(r.of("done").map((e) => e.stop)).toEqual(["end_turn", "cancelled"]);
    r.cleanup();
  });
});

describe("an engine made later knows what earlier ones were told", () => {
  test.skipIf(process.platform === "win32")("a command taken over by a new engine still belongs to the device and is stopped with it; one whose device is no longer listed is not taken back", async () => {
    const jobsDir = mkdtempSync(join(tmpdir(), "navvied-grants-"));
    const script = (req: ModelRequest) => (answered(req) ? { text: "left it running" } : { calls: [{ name: "Bash", args: { command: "sleep 30", run_in_background: true } }] });
    const sameProgram = new TestDevices();
    const first = rig(script, { mode: "bypass", jobsDir, sessionId: "kept", originBook: sameProgram.book } as never);
    first.engine.handle(prompt("from the phone", { qid: "a", mode: "bypass" }), "phone");
    await first.engine.idle();
    const second = rig(() => ({ text: "ok" }), { jobsDir, sessionId: "kept", originBook: sameProgram.book } as never);
    await until(() => second.of("job").some((e) => e.status === "running"));
    sameProgram.remove("phone");
    await until(() => second.of("job").some((e) => e.status !== "running"));
    const third = rig(script, { mode: "bypass", jobsDir, sessionId: "other", originBook: new TestDevices().book } as never);
    third.engine.handle(prompt("from the phone", { qid: "a", mode: "bypass" }), "phone");
    await third.engine.idle();
    const noLongerListed = new OriginBook({ stands: () => false, whenRemoved: () => () => undefined });
    const afterRestart = rig(() => ({ text: "ok" }), { jobsDir, sessionId: "other", originBook: noLongerListed } as never);
    await until(() => third.of("job").some((e) => e.status !== "running") && afterRestart.of("job").some((e) => e.status !== "running"));
    for (const r of [first, second, third, afterRestart]) r.cleanup();
  }, 30_000);
});

