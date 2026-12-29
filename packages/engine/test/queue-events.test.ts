import { afterAll, describe, expect, test } from "bun:test";
import { HOOK_MS, cleanupAll, prompt, rig, until } from "./helpers.ts";

afterAll(cleanupAll, HOOK_MS);

/** A turn that takes a second (a command that sleeps), so there is time to send more while it runs. */
const busy = (req: { messages: { role: string }[] }) => (req.messages[req.messages.length - 1]?.role === "tool" ? { text: "an answer" } : { calls: [{ name: "Bash", args: { command: "sleep 1" } }] });

describe("a message that waits its turn is told to every window", () => {
  test("it is announced as queued when the agent is busy, and then taken as usual; the first message is not queued", async () => {
    const r = rig(busy);
    r.send(prompt("start", { qid: "a" }));
    await until(() => r.of("taken").length === 1);
    r.send(prompt("a second thought", { qid: "b" }));
    await r.engine.idle();
    const queued = r.of("queued");
    expect(queued).toEqual([{ ev: "queued", qid: "b", text: "a second thought" }]);
    expect(r.of("taken").map((e) => e.qid)).toEqual(expect.arrayContaining(["a", "b"]));
    expect(r.of("dropped")).toHaveLength(0);
    r.cleanup();
  });

  test("revoking what one device asked for drops only its waiting messages, and the work of others goes on", async () => {
    const r = rig(busy);
    r.send(prompt("start", { qid: "a" }));
    await until(() => r.of("taken").length === 1);
    r.engine.handle(prompt("from the phone", { qid: "b" }), "phone");
    r.send(prompt("typed here", { qid: "c" }));
    r.devices.remove("phone");
    await r.engine.idle();
    expect(r.of("dropped")).toEqual([{ ev: "dropped", qids: ["b"] }]);
    expect(r.of("taken").map((e) => e.qid)).toEqual(["a", "c"]);
    expect(r.of("done").map((e) => e.stop)).toEqual(["end_turn"]);
    r.cleanup();
  });

  test("revoking the device whose message is being worked on stops that turn and then runs what others have waiting", async () => {
    const r = rig(busy);
    r.engine.handle(prompt("from the phone", { qid: "a" }), "phone");
    await until(() => r.of("tool").length > 0);
    r.send(prompt("typed here", { qid: "b" }));
    r.devices.remove("phone");
    await r.engine.idle();
    expect(r.of("done").map((e) => e.stop)).toEqual(["cancelled", "end_turn"]);
    expect(r.of("taken").map((e) => e.qid)).toEqual(["a", "b"]);
    expect(r.of("dropped")).toHaveLength(0);
    r.cleanup();
  });

  test("a person who stops the agent after a revocation still takes every waiting message off", async () => {
    const r = rig(busy);
    r.engine.handle(prompt("from the phone", { qid: "a" }), "phone");
    await until(() => r.of("tool").length > 0);
    r.send(prompt("typed here", { qid: "b" }));
    r.devices.remove("phone");
    r.send({ cmd: "cancel" });
    await r.engine.idle();
    expect(r.of("dropped")).toEqual([{ ev: "dropped", qids: ["b"], unread: true }]);
    expect(r.of("done").map((e) => e.stop)).toEqual(["cancelled"]);
    r.cleanup();
  });

  test("revoking a device that asked for nothing, or whose turn is over, changes nothing", async () => {
    const r = rig(busy);
    r.engine.handle(prompt("from the phone", { qid: "a" }), "phone");
    await r.engine.idle();
    r.send(prompt("typed here", { qid: "b" }));
    await until(() => r.of("tool").some((e) => e.status === "running") && r.of("taken").length === 2);
    r.devices.remove("phone");
    r.devices.remove("someone else");
    await r.engine.idle();
    expect(r.of("done").map((e) => e.stop)).toEqual(["end_turn", "end_turn"]);
    r.cleanup();
  });

  test("stopping the agent takes the waiting messages off every screen", async () => {
    const r = rig(busy);
    r.send(prompt("start", { qid: "a" }));
    await until(() => r.of("taken").length === 1);
    r.send(prompt("one more", { qid: "b" }));
    r.send(prompt("and another", { qid: "c" }));
    r.send({ cmd: "cancel" });
    await r.engine.idle();
    expect(r.of("dropped")).toEqual([{ ev: "dropped", qids: ["b", "c"], unread: true }]);
    // They were never taken.
    expect(r.of("taken").map((e) => e.qid)).not.toContain("c");
    r.cleanup();
  });
});
