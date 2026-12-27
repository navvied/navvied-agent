import { describe, expect, test } from "bun:test";
import { agentTurn, askSentence, personMayAnswer, stopAllSaid, waitingOn, type TeamTaskInfo } from "../src/index.ts";

const frame = (from: string) => `<agent-message from="${from}" kind="message" team="web">\ndone\n</agent-message>`;

describe("team words", () => {
  test("a turn from another agent has its name and loses the frame; the person's own does not count as one", () => {
    expect(agentTurn(frame("Mia"))).toEqual({ name: "Mia", text: "done" });
    expect(agentTurn("hello", { agent: "x", name: "Sam" })).toEqual({ name: "Sam", text: "hello" });
    expect(agentTurn(frame("you"), { agent: "you", name: "you" })).toEqual({ text: "done" });
    expect(agentTurn("hello")).toEqual({ text: "hello" });
  });
  test("a plan can always be answered by the person, a stop between two agents cannot", () => {
    expect([askSentence({ id: "a", from: "Mia", to: "Rio", kind: "plan" }), personMayAnswer({ id: "a", from: "Mia", to: "Rio", kind: "plan" })]).toEqual(["Mia asks to approve a plan", true]);
    expect([askSentence({ id: "a", from: "Rio", to: "Mia", kind: "stop" }), personMayAnswer({ id: "a", from: "Rio", to: "Mia", kind: "stop" })]).toEqual(["Rio asked Mia to stop", false]);
  });
  test("a task waits only on tasks that are still open", () => {
    const t = (id: string, number: number, status: TeamTaskInfo["status"], blockedBy: string[] = []): TeamTaskInfo => ({ id, number, subject: "s", status, blockedBy, ready: false });
    const all = [t("a", 1, "completed"), t("b", 2, "pending"), t("c", 3, "pending", ["a", "b"])];
    expect(waitingOn(all[2]!, all)).toBe("Waiting on 2");
  });

  test("stop all says the total stopped on every computer and names the ones that could not be reached", () => {
    expect(stopAllSaid(3, [])).toBe("Stopped 3 agents.");
    expect(stopAllSaid(1, ["Computer B", "Computer C"])).toBe("Stopped 1 agent. Not reachable: Computer B, Computer C.");
    expect(stopAllSaid(0, ["Computer B"])).toBe("No agent is on. Not reachable: Computer B.");
  });
});
