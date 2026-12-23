import { afterAll, describe, expect, test } from "bun:test";
import { CUT_NOTE } from "../src/index.ts";
import { MAX_ATTEMPTS } from "../src/providers/retry.ts";
import { cleanupAll, prompt, rig } from "./helpers.ts";

afterAll(async () => { await cleanupAll(); });

describe("a model connection cut in the middle of an answer", () => {
  test("keeps what was said, and the turn goes on from there without an error", async () => {
    const r = rig((_req, n) => (n === 0 ? { cutAfter: "The cause is the init" } : { text: "binary of the wrong version." }));
    await r.turn(prompt("why does it fail"));
    expect(r.of("error")).toEqual([]);
    expect(r.text()).toContain("The cause is the init");
    expect(r.text()).toContain("binary of the wrong version.");
    const again = r.provider.requests[1]!.messages;
    expect(again.at(-2)).toMatchObject({ role: "assistant", content: "The cause is the init" });
    expect(again.at(-1)).toMatchObject({ role: "user", content: CUT_NOTE });
    r.cleanup();
  });

  test("a connection that keeps dropping ends the turn in plain words, never the network library's", async () => {
    const r = rig(() => ({ cutAfter: "part" }));
    await r.turn(prompt("go"));
    const said = r.of("error").map((e) => e.msg).join(" ");
    expect(said).toContain("was cut while it answered");
    expect(said).not.toContain("verbose");
    expect(r.provider.requests.length).toBeLessThanOrEqual(MAX_ATTEMPTS);
    r.cleanup();
  });
});
