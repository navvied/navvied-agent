import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { HistoryItem } from "@navvied/protocol";
import { OUT_OF_ITS_FOLDER, importedId, listSessions, readSession, type SessionFormat, type SessionPart } from "../src/session-import.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-sessions-")); dirs.push(d); return d; };
afterAll(hook("session import removes what it made", async () => { await removeTrees(dirs); }), HOOK_MS);

const put = (file: string, text: string): string => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); return file; };
const jsonl = (...records: object[]): string => `${records.map((r) => JSON.stringify(r)).join("\n")}\n`;
const readAll = (part: SessionPart) => listSessions(part).map((ref) => readSession(part, ref));

const LISTED: HistoryItem[] = [
  { k: "user", text: "list files" },
  { k: "assistant", text: "Checking." },
  { k: "tool", text: "shell", step: { status: "done", input: { command: "ls" }, output: "a.txt" } },
  { k: "assistant", text: "One file." },
];

describe("reading the saved sessions of other programs", () => {
  test("lines linked by parent: the thread to the last turn, tool results joined to their call, side branches, notes and command wrappers left out", () => {
    const root = temp();
    put(join(root, "projects", "-w-app", "s1.jsonl"), jsonl(
      { type: "summary", summary: "Old name", leafUuid: "a3" },
      { type: "user", uuid: "u0", parentUuid: null, isMeta: true, cwd: "/w/app", timestamp: "2026-01-05T09:59:00.000Z", message: { role: "user", content: "<local-command-caveat>x</local-command-caveat>" } },
      { type: "user", uuid: "u1", parentUuid: "u0", cwd: "/w/app", timestamp: "2026-01-05T10:00:00.000Z", message: { role: "user", content: "list files" } },
      { type: "user", uuid: "dead", parentUuid: "u0", cwd: "/w/app", timestamp: "2026-01-05T10:00:00.500Z", message: { role: "user", content: "a branch that was rewound" } },
      { type: "assistant", uuid: "a1", parentUuid: "u1", timestamp: "2026-01-05T10:00:01.000Z", message: { id: "m1", role: "assistant", content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "Checking." }] } },
      { type: "assistant", uuid: "a2", parentUuid: "a1", timestamp: "2026-01-05T10:00:02.000Z", message: { id: "m1", role: "assistant", content: [{ type: "tool_use", id: "t1", name: "shell", input: { command: "ls" } }] } },
      { type: "assistant", uuid: "side", parentUuid: "a2", isSidechain: true, timestamp: "2026-01-05T10:00:02.500Z", message: { role: "assistant", content: "helper work" } },
      { type: "user", uuid: "r1", parentUuid: "a2", timestamp: "2026-01-05T10:00:03.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "a.txt" }] }] } },
      { type: "user", uuid: "c1", parentUuid: "r1", timestamp: "2026-01-05T10:00:03.500Z", message: { role: "user", content: "<command-name>/cost</command-name>" } },
      { type: "assistant", uuid: "a3", parentUuid: "c1", timestamp: "2026-01-05T10:00:04.000Z", message: { id: "m2", role: "assistant", content: [{ type: "text", text: "One file." }] } },
      { type: "ai-title", aiTitle: "List the files" },
    ));
    expect(readAll({ format: "tree-content", root })).toEqual([{ title: "List the files", project: "app", updated: Date.parse("2026-01-05T10:00:04.000Z"), items: LISTED }]);
  });

  test("a rollout: the person's own words from their events, calls and outputs by id, the title from the index beside the sessions", () => {
    const root = temp();
    put(join(root, "session_index.jsonl"), jsonl({ id: "th1", thread_name: "Old" }, { id: "th1", thread_name: "List files in app" }));
    put(join(root, "sessions", "2026", "01", "05", "rollout-2026-01-05T10-00-00-th1.jsonl"), jsonl(
      { timestamp: "2026-01-05T10:00:00.000Z", type: "session_meta", payload: { id: "th1", cwd: "C:\\w\\app" } },
      { timestamp: "2026-01-05T10:00:00.500Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>x</environment_context>" }] } },
      { timestamp: "2026-01-05T10:00:01.000Z", type: "event_msg", payload: { type: "user_message", message: "list files" } },
      { timestamp: "2026-01-05T10:00:01.000Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "list files" }] } },
      { timestamp: "2026-01-05T10:00:01.500Z", type: "response_item", payload: { type: "reasoning", summary: [] } },
      { timestamp: "2026-01-05T10:00:02.000Z", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Checking." }] } },
      { timestamp: "2026-01-05T10:00:03.000Z", type: "response_item", payload: { type: "function_call", name: "shell", arguments: "{\"command\":\"ls\"}", call_id: "c1" } },
      { timestamp: "2026-01-05T10:00:04.000Z", type: "response_item", payload: { type: "function_call_output", call_id: "c1", output: "a.txt" } },
      { timestamp: "2026-01-05T10:00:05.000Z", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "One file." }] } },
    ));
    put(join(root, "sessions", "2026", "01", "05", "rollout-old.jsonl.zst"), "compressed");
    expect(readAll({ format: "rollout", root })).toEqual([{ title: "List files in app", project: "app", updated: Date.parse("2026-01-05T10:00:05.000Z"), items: LISTED }]);
  });

  test("lines of parts linked by parent: calls and responses by id, notices from the program are not the person's words", () => {
    const root = temp();
    put(join(root, "projects", "-w-app", "chats", "s1.jsonl"), jsonl(
      { uuid: "u1", parentUuid: null, type: "user", cwd: "/w/app", timestamp: "2026-01-05T10:00:00.000Z", message: { role: "user", parts: [{ text: "list files" }] } },
      { uuid: "a1", parentUuid: "u1", type: "assistant", cwd: "/w/app", timestamp: "2026-01-05T10:00:01.000Z", message: { role: "model", parts: [{ text: "thinking", thought: true }, { text: "Checking." }, { functionCall: { id: "c1", name: "shell", args: { command: "ls" } } }] } },
      { uuid: "r1", parentUuid: "a1", type: "tool_result", cwd: "/w/app", timestamp: "2026-01-05T10:00:02.000Z", message: { role: "user", parts: [{ functionResponse: { id: "c1", name: "shell", response: { output: "a.txt" } } }] }, toolCallResult: { callId: "c1", status: "success" } },
      { uuid: "n1", parentUuid: "r1", type: "user", subtype: "notification", cwd: "/w/app", timestamp: "2026-01-05T10:00:02.500Z", message: { role: "user", parts: [{ text: "a job finished" }] } },
      { uuid: "a2", parentUuid: "n1", type: "assistant", cwd: "/w/app", timestamp: "2026-01-05T10:00:03.000Z", message: { role: "model", parts: [{ text: "One file." }] } },
      { uuid: "t1", parentUuid: "a2", type: "system", subtype: "custom_title", systemPayload: { customTitle: "Files" } },
    ));
    put(join(root, "projects", "-w-app", "chats", "s1.ledger.jsonl"), jsonl({ not: "a transcript" }));
    expect(readAll({ format: "tree-parts", root })).toEqual([{ title: "Files", project: "app", updated: Date.parse("2026-01-05T10:00:03.000Z"), items: LISTED }]);
  });

  test("a chat log replayed: a message written again replaces itself, a rewind drops what followed, and the older whole-file form reads the same", () => {
    const root = temp();
    const user = { id: "m1", timestamp: "2026-01-05T10:00:01.000Z", type: "user", content: [{ text: "list files" }] };
    const reply = { id: "m2", timestamp: "2026-01-05T10:00:02.000Z", type: "gemini", content: "Checking.", toolCalls: [{ id: "c1", name: "shell", args: { command: "ls" }, status: "success", result: [{ functionResponse: { id: "c1", name: "shell", response: { output: "a.txt" } } }] }] };
    const last = { id: "m4", timestamp: "2026-01-05T10:00:04.000Z", type: "gemini", content: "One file." };
    put(join(root, "tmp", "app", "chats", "session-2026-01-05T10-00-aaaa.jsonl"), jsonl(
      { sessionId: "s1", projectHash: "ab", startTime: "2026-01-05T10:00:00.000Z", kind: "main" },
      user, { ...reply, content: "draft" }, { id: "m3", timestamp: "2026-01-05T10:00:03.000Z", type: "user", content: [{ text: "undo me" }] }, { $rewindTo: "m3" }, reply,
      { id: "r1", timestamp: "2026-01-05T10:00:03.000Z", type: "user", content: [{ functionResponse: { id: "c1", response: { output: "a.txt" } } }] },
      { id: "i1", timestamp: "2026-01-05T10:00:03.500Z", type: "info", content: "saved" }, last, { $set: { summary: "List the files" } },
    ));
    put(join(root, "tmp", "old", "chats", "session-2025-12-01T10-00-bbbb.json"), JSON.stringify({ sessionId: "s0", summary: "List the files", messages: [user, reply, last] }));
    const expected = { title: "List the files", updated: Date.parse("2026-01-05T10:00:04.000Z"), items: LISTED };
    const read = readAll({ format: "chat-log", root });
    expect(read).toEqual([expected, expected]);
  });

  const store = (file: string, shape: "parts" | "messages"): void => {
    mkdirSync(dirname(file), { recursive: true });
    const db = new Database(file);
    if (shape === "parts") {
      db.run("CREATE TABLE session (id TEXT, parent_id TEXT, title TEXT, directory TEXT, time_created INTEGER, time_updated INTEGER)");
      db.run("CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT)");
      db.run("CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, data TEXT)");
      db.run("INSERT INTO session VALUES ('ses_1', NULL, 'List files', '/w/app', 1, 1767607204000), ('ses_child', 'ses_1', 'helper', '/w/app', 1, 2)");
      db.run("INSERT INTO message VALUES ('msg_1', 'ses_1', 1, ?), ('msg_2', 'ses_1', 2, ?)", [JSON.stringify({ role: "user" }), JSON.stringify({ role: "assistant" })]);
      const parts = [["prt_1", "msg_1", { type: "text", text: "list files" }], ["prt_2", "msg_1", { type: "text", text: "context", synthetic: true }], ["prt_3", "msg_2", { type: "reasoning", text: "hmm" }], ["prt_4", "msg_2", { type: "text", text: "Checking." }], ["prt_5", "msg_2", { type: "tool", tool: "shell", callID: "c1", state: { status: "completed", input: { command: "ls" }, output: "a.txt" } }], ["prt_6", "msg_2", { type: "text", text: "One file." }]] as const;
      for (const [id, message, data] of parts) db.run("INSERT INTO part VALUES (?, ?, 'ses_1', ?)", [id, message, JSON.stringify(data)]);
    } else {
      db.run("CREATE TABLE session_v2 (id TEXT, project_id TEXT, parent_id TEXT, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER)");
      db.run("CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT)");
      db.run("CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT, data TEXT)");
      db.run("INSERT INTO session_v2 VALUES ('ses_1', 'p', NULL, '/w/app', 'List files', 1, 1767607204000)");
      db.run("INSERT INTO session_message VALUES ('msg_1', 'ses_1', 'user', 1, 1, 1, ?), ('msg_2', 'ses_1', 'assistant', 2, 2, 2, ?)", [JSON.stringify({ text: "list files" }), JSON.stringify({ content: [{ type: "text", text: "One file." }] })]);
      db.run("INSERT INTO session_part VALUES ('msg_2', 'ses_1', 0, 'text', NULL, ?), ('msg_2', 'ses_1', 1, 'tool', 'c1', ?)", [JSON.stringify({ type: "text", text: "Checking." }), JSON.stringify({ type: "tool", id: "c1", name: "shell", state: { status: "completed", input: { command: "ls" }, content: [{ type: "text", text: "a.txt" }] } })]);
    }
    db.close();
  };

  test("a store of sessions, in both of its shapes: top sessions only, parts in order, one tool part holds the call and its result", () => {
    for (const shape of ["parts", "messages"] as const) {
      const root = temp();
      store(join(root, "store.db"), shape);
      put(join(root, "notes.db"), "not a database");
      const part: SessionPart = { format: "part-store", root };
      expect(listSessions(part).map((r) => r.key)).toEqual(["store.db#ses_1"]);
      expect(readAll(part)).toEqual([{ title: "List files", project: "app", updated: 1767607204000, items: LISTED }]);
    }
  });
});

describe("what is listed", () => {
  test("a file that is a link out of the program's folder is refused and said why; a link inside it is read; a session with no word of the person is nothing", () => {
    const outside = temp(), root = temp();
    const leak = put(join(outside, "leak.jsonl"), jsonl({ type: "user", uuid: "u", message: { role: "user", content: "SECRET-FILE" } }));
    const kept = put(join(root, "projects", "a", "kept.jsonl"), jsonl({ type: "user", uuid: "u", message: { role: "user", content: "hello" } }));
    put(join(root, "projects", "a", "empty.jsonl"), jsonl({ type: "summary", summary: "nothing said" }));
    symlinkSync(leak, join(root, "projects", "a", "leak.jsonl"));
    symlinkSync(outside, join(root, "projects", "linked"));
    symlinkSync(kept, join(root, "projects", "a", "alias.jsonl"));
    const notRead: { file: string; why: string }[] = [];
    const part: SessionPart = { format: "tree-content", root };
    const refs = listSessions(part, notRead);
    expect(notRead.map((r) => [r.file.slice(root.length), r.why])).toEqual([[join("/", "projects", "a", "leak.jsonl"), OUT_OF_ITS_FOLDER], [join("/", "projects", "linked", "leak.jsonl"), OUT_OF_ITS_FOLDER]]);
    expect(refs.map((r) => r.key).sort()).toEqual(["projects/a/alias.jsonl", "projects/a/empty.jsonl", "projects/a/kept.jsonl"]);
    expect(refs.map((r) => readSession(part, r)?.items.map((i) => i.text) ?? null).sort()).toEqual([["hello"], ["hello"], null]);
    expect(JSON.stringify(refs.map((r) => readSession(part, r)))).not.toContain("SECRET-FILE");
  });

  test("each session has one id that does not change, so it is brought in once", () => {
    const format: SessionFormat = "rollout";
    expect(importedId(format, "sessions/a.jsonl")).toBe(importedId(format, "sessions/a.jsonl"));
    expect(importedId(format, "sessions/a.jsonl")).not.toBe(importedId("tree-content", "sessions/a.jsonl"));
    expect(importedId(format, "sessions/a.jsonl")).toMatch(/^[A-Za-z0-9_-]{1,80}$/);
  });

  test("a missing folder is nothing, not an error", () => {
    for (const format of ["tree-content", "tree-parts", "rollout", "chat-log", "part-store"] as const) expect(listSessions({ format, root: join(temp(), "none") })).toEqual([]);
  });
});
