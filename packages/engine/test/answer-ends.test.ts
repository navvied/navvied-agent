import { afterAll, describe, expect, test } from "bun:test";
import { cleanupAll, prompt, rig, HOOK_MS } from "./helpers.ts";

afterAll(cleanupAll, HOOK_MS);

describe("an answer that ends without being one", () => {
  test("a blocked answer is said to be blocked, with what came before it", async () => {
    for (const finish of ["content_filter", "SAFETY", "refusal"]) {
      const r = rig(() => ({ text: "I can", finish }));
      await r.turn(prompt("go"));
      expect(r.of("error").map((e) => e.msg)).toEqual(["The model's service blocked this answer. Ask in other words, or choose another model."]);
      expect(r.provider.requests.length).toBe(1);
      r.cleanup();
    }
  });

  test("a turn that ends in thoughts alone goes on to its answer", async () => {
    const r = rig((_, n) => (n === 0 ? { thought: "The answer is four." } : { text: "Four." }));
    await r.turn(prompt("two and two?"));
    expect(r.text()).toBe("Four.");
    expect(JSON.stringify(r.provider.requests[1]!.messages.at(-1))).toContain("gave no answer");
    r.cleanup();
  });

  test("thoughts alone every time end in a sentence, not in silence and not without end", async () => {
    const r = rig((_, n) => ({ thought: `Thinking about part ${n} of it.` }));
    await r.turn(prompt("go"));
    expect(r.of("error").map((e) => e.msg)).toEqual(["Stopped: the model thought but gave no answer every time. Send a message to go on, or choose another model."]);
    r.cleanup();
  });

  test("a tool call torn off where the stream ended without a finish is not run, and the turn goes on", async () => {
    const r = rig((_, n) => (n === 0 ? { calls: [{ name: "Bash", rawArgs: '{"command": "echo to' }], finish: "" } : { text: "done" }), { mode: "auto" } as never);
    await r.turn(prompt("go", { mode: "auto" }));
    expect(r.of("tool").at(-1)).toMatchObject({ outcome: "skipped" });
    expect(r.text()).toBe("done");
    r.cleanup();
  });
});
