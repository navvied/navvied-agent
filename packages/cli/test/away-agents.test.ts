import { describe, expect, test } from "bun:test";
import { awayAgents } from "../src/away-agents.ts";

const computers = async () => [{ id: "c-mac", name: "Mac" }];

describe("what another computer said, as the desk sees it", () => {
  test("a refusal is a refusal whatever its words; only no answer at all is a delivery nobody knows about", async () => {
    const refusing = awayAgents({ computers, here: () => "c-here", talk: async (_c, _s, until) => until({ ev: "error", msg: "no-answer" }) ?? { ok: true } });
    expect(await refusing.request("c-mac", { to: "m1", action: "wake", from: "Rio", sender: "c-rio" })).toEqual({ ok: false, msg: "no-answer", delivery: "refused" });
    const silent = awayAgents({ computers, here: () => "c-here", talk: async () => ({ ok: false, msg: "no-answer" }) });
    expect(await silent.message("c-mac", { to: "m1", from: "Rio", sender: "c-rio", text: "hi", hop: 1 })).toEqual({ ok: false, msg: "Mac is not reachable.", delivery: "unknown" });
    const sent: object[] = [];
    const telling = awayAgents({ computers, here: () => "c-here", talk: async (_c, send, until) => { sent.push(...send); return until({ ev: "notice", msg: "Sent to Mia." }) ?? { ok: false }; } });
    expect(await telling.message("c-mac", { to: "m1", from: "Rio", sender: "c-rio", thread: "ab12cd34", text: "hi", hop: 1, kind: "stop_request" })).toEqual({ ok: true, msg: "Sent to Mia." });
    expect(sent).toEqual([{ cmd: "agent.message", to: "m1", text: "hi", from: "Rio", sender: "c-rio", thread: "ab12cd34", hop: 1, messageKind: "stop_request" }]);
    await telling.message("c-mac", { to: "m1", from: "Rio", sender: "c-rio", text: "check", hop: 1, team: "web", context: [{ from: "you", text: "who is free?" }] });
    expect(sent.at(-1)).toEqual({ cmd: "agent.message", to: "m1", text: "check", from: "Rio", sender: "c-rio", hop: 1, team: "web", context: [{ from: "you", text: "who is free?" }] });
  });

  test("a computer with an older navvied that does not know an action is said in plain words", async () => {
    const older = awayAgents({ computers, here: () => "c-here", talk: async (_c, _s, until) => until({ ev: "error", msg: "agent.remote.action must be wake, stop, join, leave, tasks, take, update, state" }) ?? { ok: true } });
    expect(await older.request("c-mac", { to: "m1", action: "state", from: "Rio", sender: "c-rio", team: "web" })).toEqual({ ok: false, msg: "Mac has an older navvied that cannot do this. Update navvied on Mac.", delivery: "refused" });
  });
});
