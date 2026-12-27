import { describe, expect, test } from "bun:test";
import type { EngineEvent } from "@navvied/protocol";
import { BackgroundNotices } from "../src/background-notices.ts";

const listed = (items: { id: string; title: string }[]): EngineEvent => ({ ev: "sessions", items: items.map((s) => ({ ...s, updated: 1, messages: 2 })) });
const done: EngineEvent = { ev: "done", stop: "end_turn" };

describe("a conversation that finishes in the background is said once, by its title", () => {
  test("each conversation gets one line naming it, and the same notice never repeats", () => {
    const n = new BackgroundNotices();
    n.learn(listed([{ id: "a", title: "Fix the login page" }, { id: "b", title: "Phone module" }]));
    const said = [n.noticeOf(done, "a"), n.noticeOf(done, "a"), n.noticeOf(done, "b"), n.noticeOf(done, "a")].filter(Boolean).map((x) => x!.text);
    expect(said).toEqual([
      "A conversation finished in the background: Fix the login page. /resume opens it.",
      "A conversation finished in the background: Phone module. /resume opens it.",
    ]);
  });

  test("a conversation opened again may be said again when it next finishes", () => {
    const n = new BackgroundNotices();
    n.learn(listed([{ id: "a", title: "Fix the login page" }]));
    expect(n.noticeOf(done, "a")).toBeDefined();
    n.learn({ ev: "loaded", id: "a", items: [] } as unknown as EngineEvent);
    expect(n.noticeOf(done, "a")?.text).toBe("A conversation finished in the background: Fix the login page. /resume opens it.");
  });

  test("waiting for an answer is its own notice, and an untitled conversation keeps the plain sentence", () => {
    const n = new BackgroundNotices();
    expect(n.noticeOf({ ev: "approval", id: "x", tool: "Bash", input: {} } as unknown as EngineEvent, "c")?.text).toBe("A conversation in the background waits for your answer. /resume opens it.");
    expect(n.noticeOf(done, "c")?.text).toBe("A conversation finished in the background. /resume opens it.");
    expect(n.noticeOf({ ev: "question", id: "y" } as unknown as EngineEvent, "c")).toBeUndefined();
  });
});
