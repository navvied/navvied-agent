import { afterAll, afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { limitOverMs } from "../src/providers/net.ts";
import { ProviderError } from "../src/providers/provider-error.ts";
import { HOOK_MS, cleanupAll, prompt, rig, type Step } from "./helpers.ts";

afterAll(cleanupAll, HOOK_MS);
afterEach(() => { setSystemTime(); });

const HOUR = 3_600_000, NOON = Date.parse("2026-12-30T12:00:00Z");
const limited = (overIn?: number, said = "slow down"): Step => ({ error: new ProviderError(`the model endpoint answered 429: ${said}`, 429, overIn) });

const at = () => {
  const waits: number[] = [];
  setSystemTime(NOON);
  return { waits, retry: { attempts: 1, sleep: async (ms: number) => { waits.push(ms); setSystemTime(Date.now() + ms); } } };
};
const slept = (waits: readonly number[]): number => waits.reduce((sum, ms) => sum + ms, 0);

describe("a usage limit that names its end", () => {
  test("is waited for however long it is, told once, and the work goes on in the same turn knowing that time has passed", async () => {
    const { waits, retry } = at();
    const r = rig((_req, n) => (n === 0 ? limited(5 * HOUR) : { text: "done" }), { wake: true, retry });
    await r.turn(prompt("go"));
    expect(slept(waits)).toBe(5 * HOUR);
    expect(r.of("retry")).toEqual([{ ev: "retry", reason: "the model's limit is reached", attempt: 1, of: 1, inSeconds: 5 * 3600 }]);
    expect([r.text(), r.of("error").length, r.of("done").map((e) => e.stop)]).toEqual(["done", 0, ["end_turn"]]);
    expect(JSON.stringify(r.provider.requests.at(-1)!.messages)).toContain("you waited for its end");
    r.cleanup();
  });

  test("the day's allowance ends with the day; one that needs money ends the turn", async () => {
    const { waits, retry } = at();
    const day = rig((_req, n) => (n === 0 ? limited(undefined, '{"error":{"type":"daily_limit","message":"Today is used up."}}') : { text: "done" }), { wake: true, retry });
    await day.turn(prompt("go"));
    expect([slept(waits), day.text()]).toEqual([12 * HOUR, "done"]);
    const money = rig(() => limited(undefined, '{"error":{"type":"budget_exhausted","message":"All used."}}'), { wake: true, retry });
    await money.turn(prompt("go"));
    expect(money.of("done").map((e) => e.stop)).toEqual(["error"]);
    day.cleanup();
    money.cleanup();
  });

  test("one with no end given, and one where nobody keeps the conversation open, end the turn as before", async () => {
    const { retry } = at();
    const unknown = rig(() => limited(), { wake: true, retry }), once = rig(() => limited(HOUR), { retry });
    for (const r of [unknown, once]) { await r.turn(prompt("go")); expect(r.of("done").map((e) => e.stop)).toEqual(["error"]); r.cleanup(); }
  });

  test("Stop ends the wait; a message of the person tries at once", async () => {
    const stopped = rig(() => limited(HOUR), { wake: true, retry: { attempts: 1 } });
    stopped.send(prompt("go"));
    await stopped.when(() => stopped.of("retry").length === 1);
    stopped.send({ cmd: "cancel" });
    await stopped.engine.idle();
    expect(stopped.of("done").map((e) => e.stop)).toEqual(["cancelled"]);
    const written = rig((_req, n) => (n === 0 ? limited(HOUR) : { text: "here" }), { wake: true, retry: { attempts: 1 } });
    written.send(prompt("go"));
    await written.when(() => written.of("retry").length === 1);
    written.send(prompt("are you there?"));
    await written.engine.idle();
    expect([written.text(), written.of("done").map((e) => e.stop)]).toEqual(["here", ["end_turn"]]);
    stopped.cleanup();
    written.cleanup();
  });

  test("a service that keeps saying it is over at once is not asked without pause", async () => {
    const { waits, retry } = at();
    const r = rig((_req, n) => (n < 6 ? limited(0) : { text: "done" }), { wake: true, retry });
    await r.turn(prompt("go"));
    expect(r.of("retry").map((e) => e.inSeconds)).toEqual([1, 2, 4, 8, 16, 32]);
    expect(slept(waits)).toBe(63_000);
    r.cleanup();
  });
});

test("the end of a limit is read from the header or the words of each service", () => {
  const over = (headers: Record<string, string>, body = ""): number | undefined => limitOverMs(new Response("", { status: 429, headers }), body, NOON);
  const seconds = String(NOON / 1000 + 60);
  expect(over({ "retry-after": "90" })).toBe(90_000);
  expect(over({ "some-ratelimit-unified-7d-reset": String(NOON), "some-ratelimit-unified-reset": seconds })).toBe(60_000);
  expect(over({ "x-ratelimit-reset": String(NOON + 5_000) })).toBe(5_000);
  expect(over({ "ratelimit-reset": "30" })).toBe(30_000);
  expect(over({ "x-ratelimit-reset-tokens": "6m0s" })).toBeUndefined();
  expect(over({}, '{"error":{"type":"usage_limit_reached","resets_in_seconds":7200}}')).toBe(2 * HOUR);
  expect(over({}, `{"error":{"resets_at":${seconds}}}`)).toBe(60_000);
  expect(over({}, '{"error":{"resets_at":"2026-12-30T13:00:00Z"}}')).toBe(HOUR);
  expect(over({}, '{"details":[{"retryDelay":"34.5s"}]}')).toBe(34_500);
  expect(over({}, '{"error":"slow down"}')).toBeUndefined();
  expect(over({ "x-ratelimit-reset": String(NOON - 5_000) })).toBeUndefined();
});
