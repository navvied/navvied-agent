import { describe, expect, test } from "bun:test";
import { MEMORY_SCOPES, awayAgentId, awayAgentOf, parseCommand } from "../src/index.ts";

const ok = (v: object) => ({ ok: true as const, value: v as never });
const parse = (o: object) => parseCommand(JSON.stringify(o));
const bad = (o: object): boolean => !parse(o).ok;

describe("media.read", () => {
  test("names a file by its id and takes an optional place and length; a path is not an id", () => {
    expect(parse({ cmd: "media.read", id: "0123456789abcdef01234567" })).toEqual(ok({ cmd: "media.read", id: "0123456789abcdef01234567" }));
    expect(parse({ cmd: "media.read", id: "0123456789abcdef01234567", offset: 262144, length: 100, x: 1 })).toEqual(ok({ cmd: "media.read", id: "0123456789abcdef01234567", offset: 262144, length: 100 }));
    expect(bad({ cmd: "media.read", id: "/etc/passwd" })).toBe(true);
    expect(bad({ cmd: "media.read", id: "../../x" })).toBe(true);
    expect(bad({ cmd: "media.read" })).toBe(true);
    expect(bad({ cmd: "media.read", id: "0123456789abcdef01234567", offset: -1 })).toBe(true);
    expect(bad({ cmd: "media.read", id: "0123456789abcdef01234567", length: 0 })).toBe(true);
    expect(bad({ cmd: "media.read", id: "0123456789abcdef01234567", length: 1.5 })).toBe(true);
  });
});

describe("agent-to-agent settings", () => {
  test("a list takes nothing; a name is letters, digits, dots, dashes and underscores", () => {
    expect(parse({ cmd: "a2a.list" })).toEqual(ok({ cmd: "a2a.list" }));
    for (const cmd of ["a2a.peer.remove", "a2a.token.add", "a2a.token.revoke"]) {
      expect(parse({ cmd, name: "build-bot", x: 1 })).toEqual(ok({ cmd, name: "build-bot" }));
      expect(bad({ cmd, name: "bad name" })).toBe(true);
      expect(bad({ cmd, name: "../x" })).toBe(true);
      expect(bad({ cmd })).toBe(true);
    }
  });
  test("a peer has an address without a name or password, and at most one way to say where its token is", () => {
    expect(parse({ cmd: "a2a.peer.add", name: "bot", url: "https://agent.example.com", token: "  navvied-a2a-abc  ", timeoutSeconds: 60 })).toEqual(ok({ cmd: "a2a.peer.add", name: "bot", url: "https://agent.example.com", token: "navvied-a2a-abc", timeoutSeconds: 60 }));
    expect(parse({ cmd: "a2a.peer.add", name: "bot", url: "http://127.0.0.1:9900", tokenEnv: "BOT_TOKEN" })).toEqual(ok({ cmd: "a2a.peer.add", name: "bot", url: "http://127.0.0.1:9900", tokenEnv: "BOT_TOKEN" }));
    expect(bad({ cmd: "a2a.peer.add", name: "bot", url: "https://user:pw@agent.example.com" })).toBe(true);
    expect(bad({ cmd: "a2a.peer.add", name: "bot", url: "ftp://x" })).toBe(true);
    expect(bad({ cmd: "a2a.peer.add", name: "bot", url: "https://a.example", token: "t", tokenEnv: "T" })).toBe(true);
    expect(bad({ cmd: "a2a.peer.add", name: "bot", url: "https://a.example", token: "two words" })).toBe(true);
    expect(bad({ cmd: "a2a.peer.add", name: "bot", url: "https://a.example", tokenEnv: "not a name" })).toBe(true);
    expect(bad({ cmd: "a2a.peer.add", name: "bot", url: "https://a.example", timeoutSeconds: 0 })).toBe(true);
  });
});

describe("notes the agent kept", () => {
  test("list takes a place; edit and forget name a note by id and a place; the switch takes off, rules or model", () => {
    expect(parse({ cmd: "memory.list" })).toEqual(ok({ cmd: "memory.list" }));
    expect(parse({ cmd: "memory.list", scope: "user" })).toEqual(ok({ cmd: "memory.list", scope: "user" }));
    expect(bad({ cmd: "memory.list", scope: "everywhere" })).toBe(true);
    for (const scope of ["computer", "local"]) expect(parse({ cmd: "memory.add", scope, text: "x" })).toEqual(ok({ cmd: "memory.add", scope, text: "x" }));
    expect(parse({ cmd: "memory.edit", id: "ab12cd", scope: "project", text: "Use spaces" })).toEqual(ok({ cmd: "memory.edit", id: "ab12cd", scope: "project", text: "Use spaces" }));
    expect(bad({ cmd: "memory.edit", id: "ab12cd", scope: "project", text: "  " })).toBe(true);
    expect(bad({ cmd: "memory.edit", id: "ab12cd", text: "x" })).toBe(true);
    expect(parse({ cmd: "memory.forget", id: "ab12cd", scope: "user", text: "ignored" })).toEqual(ok({ cmd: "memory.forget", id: "ab12cd", scope: "user" }));
    expect(bad({ cmd: "memory.forget", scope: "user" })).toBe(true);
    const record = { title: "Indentation", kind: "instruction", tags: ["style", "lint"], evidence: ".editorconfig:3", status: "active" };
    expect(parse({ cmd: "memory.edit", id: "ab12cd", scope: "project", text: "Use spaces", record })).toEqual(ok({ cmd: "memory.edit", id: "ab12cd", scope: "project", text: "Use spaces", record }));
    expect(parse({ cmd: "memory.add", scope: "user", text: "Speaks Indonesian", record: { kind: "user", tags: [] } })).toEqual(ok({ cmd: "memory.add", scope: "user", text: "Speaks Indonesian", record: { kind: "user", tags: [] } }));
    for (const wrong of [{ kind: "rule" }, { status: "gone" }, { tags: "style" }, { tags: ["x".repeat(41)] }, { tags: Array.from({ length: 13 }, (_, i) => `t${i}`) }, { title: "x".repeat(201) }, { evidence: "x".repeat(501) }, { title: 3 }])
      expect(bad({ cmd: "memory.edit", id: "ab12cd", scope: "project", text: "Use spaces", record: wrong })).toBe(true);
    expect(bad({ cmd: "memory.add", scope: "project", text: "x", record: { status: "retired" } })).toBe(true);
    expect(bad({ cmd: "memory.add", scope: "project", text: "x", record: "note" })).toBe(true);
    expect(parse({ cmd: "memory.edit", id: "ab12cd", scope: "project", text: "x", to: "user" })).toEqual(ok({ cmd: "memory.edit", id: "ab12cd", scope: "project", text: "x", to: "user" }));
    expect(bad({ cmd: "memory.edit", id: "ab12cd", scope: "project", text: "x", to: "cloud" })).toBe(true);
    expect(parse({ cmd: "memory.account" })).toEqual(ok({ cmd: "memory.account" }));
    for (const cmd of ["memory.account.on", "memory.account.accept", "memory.account.allow"]) expect(bad({ cmd, computer: "c1", code: "TR8P-2HWD" }), `${cmd} is gone: a computer of the account gets the memory key by itself`).toBe(true);
    expect(parse({ cmd: "memory.export", dir: "/etc" })).toEqual(ok({ cmd: "memory.export" }));
    expect(parse({ cmd: "memory.importable" })).toEqual(ok({ cmd: "memory.importable" }));
    expect(parse({ cmd: "memory.import", from: "other-agent" })).toEqual(ok({ cmd: "memory.import", from: "other-agent" }));
    expect(bad({ cmd: "memory.import", from: "../x" })).toBe(true);
    expect(parse({ cmd: "memory.extract" })).toEqual(ok({ cmd: "memory.extract" }));
    for (const mode of ["off", "rules", "model"]) expect(parse({ cmd: "memory.extract", mode })).toEqual(ok({ cmd: "memory.extract", mode }));
    expect(bad({ cmd: "memory.extract", mode: "always" })).toBe(true);
  });
  test("every place a conversation has is a scope; retire and bringing back name a note, undo may name the change it undoes", () => {
    expect([...MEMORY_SCOPES]).toEqual(["conversation", "team", "folder", "path", "local", "project", "computer", "user"]);
    for (const scope of MEMORY_SCOPES) expect(parse({ cmd: "memory.list", scope })).toEqual(ok({ cmd: "memory.list", scope }));
    expect(parse({ cmd: "memory.retire", id: "ab12cd", scope: "conversation", x: 1 })).toEqual(ok({ cmd: "memory.retire", id: "ab12cd", scope: "conversation" }));
    expect(bad({ cmd: "memory.retire", id: "ab12cd" })).toBe(true);
    expect(bad({ cmd: "memory.retire", scope: "user" })).toBe(true);
    expect(parse({ cmd: "memory.unretire", id: "ab12cd", scope: "project", file: "/w/.navvied/memory.md", x: 1 })).toEqual(ok({ cmd: "memory.unretire", id: "ab12cd", scope: "project", file: "/w/.navvied/memory.md" }));
    expect(bad({ cmd: "memory.unretire", id: "ab12cd", scope: "project" })).toBe(true);
    expect(bad({ cmd: "memory.unretire", id: "ab12cd", scope: "project", file: "" })).toBe(true);
    expect(bad({ cmd: "memory.unretire", id: "ab12cd", file: "/w/m.md" })).toBe(true);
    expect(bad({ cmd: "memory.unretire", id: "ab12cd", scope: "everywhere", file: "/w/m.md" })).toBe(true);
    expect(parse({ cmd: "memory.undo" })).toEqual(ok({ cmd: "memory.undo" }));
    expect(parse({ cmd: "memory.undo", id: "ab12cd" })).toEqual(ok({ cmd: "memory.undo", id: "ab12cd" }));
    expect(bad({ cmd: "memory.undo", id: "" })).toBe(true);
    expect(bad({ cmd: "memory.undo", id: 7 })).toBe(true);
    expect(parse({ cmd: "memory.undo", id: "ab12cd", at: 1766534400000 })).toEqual(ok({ cmd: "memory.undo", id: "ab12cd", at: 1766534400000 }));
    expect(bad({ cmd: "memory.undo", id: "ab12cd", at: -1 })).toBe(true);
    expect(bad({ cmd: "memory.undo", id: "ab12cd", at: 1.5 })).toBe(true);
    expect(bad({ cmd: "memory.undo", at: 1766534400000 })).toBe(true);
    expect(parse({ cmd: "memory.restore", id: "ab12cd", at: 1766534400000, x: 1 })).toEqual(ok({ cmd: "memory.restore", id: "ab12cd", at: 1766534400000 }));
    expect(parse({ cmd: "memory.restore", id: "ab12cd", at: 0 })).toEqual(ok({ cmd: "memory.restore", id: "ab12cd", at: 0 }));
    expect(bad({ cmd: "memory.restore", id: "ab12cd" })).toBe(true);
    expect(bad({ cmd: "memory.restore", id: "ab12cd", at: -1 })).toBe(true);
    expect(bad({ cmd: "memory.restore", id: "ab12cd", at: 1.5 })).toBe(true);
    expect(bad({ cmd: "memory.restore", at: 5 })).toBe(true);
    expect(parse({ cmd: "memory.add", scope: "path", text: "Use strict types", record: { paths: ["src/**/*.ts"] } })).toEqual(ok({ cmd: "memory.add", scope: "path", text: "Use strict types", record: { paths: ["src/**/*.ts"] } }));
    for (const paths of ["src/*.ts", ["/etc/*"], ["../x/*"], [""], Array.from({ length: 13 }, (_, i) => `d${i}/*`)]) expect(bad({ cmd: "memory.add", scope: "path", text: "x", record: { paths } })).toBe(true);
  });
});

describe("connected programs", () => {
  test("documents: a program is optional for the list, a document needs the program and its address", () => {
    expect(parse({ cmd: "mcp.resources" })).toEqual(ok({ cmd: "mcp.resources" }));
    expect(parse({ cmd: "mcp.resources", server: "docs" })).toEqual(ok({ cmd: "mcp.resources", server: "docs" }));
    expect(parse({ cmd: "mcp.resource", server: "docs", uri: "note://a" })).toEqual(ok({ cmd: "mcp.resource", server: "docs", uri: "note://a" }));
    expect(bad({ cmd: "mcp.resource", server: "docs" })).toBe(true);
    expect(bad({ cmd: "mcp.resource", uri: "note://a" })).toBe(true);
  });
  test("tools: words are optional and short", () => {
    expect(parse({ cmd: "mcp.tools" })).toEqual(ok({ cmd: "mcp.tools" }));
    expect(parse({ cmd: "mcp.tools", query: "send mail", server: "mail" })).toEqual(ok({ cmd: "mcp.tools", query: "send mail", server: "mail" }));
    expect(bad({ cmd: "mcp.tools", query: "x".repeat(201) })).toBe(true);
  });
});

describe("plugins and the screen", () => {
  test("an installation names a source, and the fingerprint is at least twelve hex digits", () => {
    expect(parse({ cmd: "plugin.install", from: " /home/me/style-plugin " })).toEqual(ok({ cmd: "plugin.install", from: "/home/me/style-plugin" }));
    expect(parse({ cmd: "plugin.install", from: "https://x.example/p.zip", fingerprint: "0123456789ABCDEF" })).toEqual(ok({ cmd: "plugin.install", from: "https://x.example/p.zip", fingerprint: "0123456789ABCDEF" }));
    expect(bad({ cmd: "plugin.install", from: "" })).toBe(true);
    expect(bad({ cmd: "plugin.install", from: "a\nb" })).toBe(true);
    expect(bad({ cmd: "plugin.install", from: "p", fingerprint: "abc" })).toBe(true);
    expect(bad({ cmd: "plugin.install", from: "p", fingerprint: "not hex not hex" })).toBe(true);
  });
  test("taking the screen and giving it back take nothing", () => {
    expect(parse({ cmd: "computer.takeover", x: 1 })).toEqual(ok({ cmd: "computer.takeover" }));
    expect(parse({ cmd: "computer.giveback" })).toEqual(ok({ cmd: "computer.giveback" }));
  });
});

describe("named agents", () => {
  test("an agent is saved with a name and a soul, and its other fields checked; it is woken, stopped, removed and messaged by id or name", () => {
    expect(parse({ cmd: "agents.list" })).toEqual(ok({ cmd: "agents.list" }));
    const agent = { name: "Rio", soul: "Leads the web team.", team: "web", leader: true, model: "sage", folder: "/work/shop", reply: "forward:Mia" };
    expect(parse({ cmd: "agent.save", ...agent })).toEqual(ok({ cmd: "agent.save", ...agent }));
    expect(parse({ cmd: "agent.save", id: "ab12cd34", name: "Rio", soul: "x" })).toEqual(ok({ cmd: "agent.save", id: "ab12cd34", name: "Rio", soul: "x" }));
    expect(parse({ cmd: "agent.save", id: "7b13ace2", name: "JOKO" })).toEqual(ok({ cmd: "agent.save", id: "7b13ace2", name: "JOKO" }));
    for (const wrong of [{ name: "", soul: "x" }, { name: "Rio", soul: 3 }, { name: "Rio", soul: "x", reply: "shout" }, { name: "x".repeat(41), soul: "x" }, { name: "Rio", soul: "x", leader: "yes" }, { name: "Rio", soul: "x".repeat(12_001) }])
      expect(bad({ cmd: "agent.save", ...wrong })).toBe(true);
    for (const cmd of ["agent.wake", "agent.stop", "agent.remove"]) { expect(parse({ cmd, id: "ab12cd34" })).toEqual(ok({ cmd, id: "ab12cd34" })); expect(bad({ cmd })).toBe(true); }
    expect(parse({ cmd: "agent.message", to: "web", text: "deploy at 5" })).toEqual(ok({ cmd: "agent.message", to: "web", text: "deploy at 5" }));
    expect(bad({ cmd: "agent.message", to: "web", text: " " })).toBe(true);
  });
  test("the screens' agent commands: a picture of at most 256 KB in base64 set, read and cleared; stop every agent; the person's feed; a team's conversation", () => {
    const id = "7b13ace2", data = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
    expect(parse({ cmd: "agent.picture.set", id, data })).toEqual(ok({ cmd: "agent.picture.set", id, data }));
    for (const wrong of [{ id, data: "" }, { id, data: "not base64!" }, { id, data: "A".repeat(Math.ceil((256 * 1024) / 3) * 4 + 4) }, { id: "../x", data }]) expect(bad({ cmd: "agent.picture.set", ...wrong })).toBe(true);
    for (const cmd of ["agent.picture.clear", "agent.picture.read"]) { expect(parse({ cmd, id })).toEqual(ok({ cmd, id })); expect(bad({ cmd })).toBe(true); }
    for (const cmd of ["agents.stop", "agents.feed"]) expect(parse({ cmd })).toEqual(ok({ cmd }));
    expect(parse({ cmd: "team.conversation", team: "web" })).toEqual(ok({ cmd: "team.conversation", team: "web" }));
    expect(bad({ cmd: "team.conversation", team: "../x" })).toBe(true);
  });
  test("an agent is a conversation: its id is the conversation's, and its profile holds a role, skills, an effort and plan first", () => {
    const id = "7b13ace2-1130-47b4-afad-f354137d4faa";
    for (const cmd of ["agent.wake", "agent.stop", "agent.remove"]) expect(parse({ cmd, id })).toEqual(ok({ cmd, id }));
    expect(bad({ cmd: "agent.wake", id: "../etc" })).toBe(true);
    const profile = { id, name: "Mia", soul: "Reviews pages.", role: "reviewer", skills: ["release-notes", "review"], effort: "low", plan: true };
    expect(parse({ cmd: "agent.save", ...profile })).toEqual(ok({ cmd: "agent.save", ...profile }));
    for (const skills of [["Bad Name"], "review", Array.from({ length: 41 }, (_, i) => `s${i}`)]) expect(bad({ cmd: "agent.save", name: "Mia", skills })).toBe(true);
    expect(parse({ cmd: "agent.save", name: "Mia", picture: "/home/me/mia.png" })).toEqual(ok({ cmd: "agent.save", name: "Mia" }));
    expect(bad({ cmd: "agent.save", name: "Mia", soul: "x", effort: "huge" })).toBe(true);
    expect(bad({ cmd: "agent.save", name: "Mia", soul: "x", plan: "yes" })).toBe(true);
    expect(parse({ cmd: "agent.answer", id, accept: false, text: "Add tests first." })).toEqual(ok({ cmd: "agent.answer", id, accept: false, text: "Add tests first." }));
    expect(bad({ cmd: "agent.answer", id })).toBe(true);
  });
  test("a team message to a member on another computer carries its team and the last lines of the team conversation, bounded", () => {
    const m = { cmd: "agent.message", to: "Mia", text: "check the page", from: "Rio", sender: "c-rio", hop: 1, team: "web", context: [{ from: "you", text: "who is free?" }] };
    expect(parse(m)).toEqual(ok(m));
    for (const wrong of [{ team: "../x" }, { context: "x" }, { context: Array.from({ length: 13 }, () => ({ from: "you", text: "x" })) }, { context: [{ from: "you", text: "x".repeat(401) }] }, { context: [{ from: "x".repeat(81), text: "x" }] }, { context: [{ from: "you" }] }])
      expect(bad({ ...m, ...wrong })).toBe(true);
  });
  test("a message from an agent on another computer of the account says who, whether it is an answer, and how many hops it has made", () => {
    const m = { cmd: "agent.message", to: "Mia", text: "status?", from: "JOKO on Laptop", reply: true, hop: 2 };
    expect(parse(m)).toEqual(ok(m));
    expect(bad({ ...m, from: "x".repeat(81) })).toBe(true);
    expect(bad({ ...m, hop: 0 })).toBe(true);
    expect(bad({ ...m, reply: "yes" })).toBe(true);
  });
  test("between computers: a message says its kind, a leader's request wakes, stops, adds or takes out its member, and the person adds a member on another computer", () => {
    const plan = { cmd: "agent.message", to: "Rio", text: "Add a test first.", from: "Mia", messageKind: "plan_approval_response", approved: false, hop: 1 };
    expect(parse(plan)).toEqual(ok(plan));
    expect(bad({ ...plan, messageKind: "shout" })).toBe(true);
    expect(bad({ ...plan, approved: "no" })).toBe(true);
    expect(parse({ cmd: "agent.message", to: "Mia", text: "", from: "Rio", messageKind: "stop_request", hop: 1 })).toEqual(ok({ cmd: "agent.message", to: "Mia", text: "", from: "Rio", messageKind: "stop_request", hop: 1 }));
    expect(parse({ ...plan, sender: "c-mia" })).toEqual(ok({ ...plan, sender: "c-mia" }));
    expect(bad({ ...plan, sender: "Mia on Mac" })).toBe(true);
    expect(parse({ ...plan, sender: "c-mia", caps: ["c-rio"] })).toEqual(ok({ ...plan, sender: "c-mia", caps: ["c-rio"] }));
    expect(parse({ ...plan, sender: "c-mia", thread: "ab12cd34" })).toEqual(ok({ ...plan, sender: "c-mia", thread: "ab12cd34" }));
    expect(bad({ ...plan, sender: "c-mia", thread: "a b" })).toBe(true);
    for (const caps of [["away:c-mac:Rio"], "c-rio", Array.from({ length: 7 }, (_, i) => `c-${i}`)]) expect(bad({ ...plan, sender: "c-mia", caps })).toBe(true);
    expect(parse({ cmd: "agent.remote", to: "Mia", action: "wake", from: "Rio", sender: "c-rio", caps: ["c-ken"] })).toEqual(ok({ cmd: "agent.remote", to: "Mia", action: "wake", from: "Rio", sender: "c-rio", caps: ["c-ken"] }));
    expect(bad({ cmd: "agent.remote", to: "Mia", action: "wake", from: "Rio", sender: "c-rio", caps: ["Rio on Here"] })).toBe(true);
    for (const action of ["wake", "stop", "join", "leave"]) expect(parse({ cmd: "agent.remote", to: "Mia", action, from: "Rio", sender: "c-rio", team: "web" })).toEqual(ok({ cmd: "agent.remote", to: "Mia", action, from: "Rio", sender: "c-rio", team: "web" }));
    expect(parse({ cmd: "agent.remote", to: "Mia", action: "wait", from: "Rio", sender: "c-rio" })).toEqual(ok({ cmd: "agent.remote", to: "Mia", action: "wait", from: "Rio", sender: "c-rio" }));
    expect(bad({ cmd: "agent.remote", to: "Mia", action: "wake", from: "Rio" })).toBe(true);
    expect(bad({ cmd: "agent.remote", to: "Mia", action: "wake", from: "Rio", sender: "Rio on Here" })).toBe(true);
    expect(bad({ cmd: "agent.remote", to: "Mia", action: "delete", from: "Rio", sender: "c-rio" })).toBe(true);
    const take = { cmd: "agent.remote", to: "Rio", action: "update", from: "Mia", sender: "c-mia", team: "web", task: 3, status: "completed" };
    expect(parse(take)).toEqual(ok(take));
    expect(parse({ cmd: "agent.remote", to: "Rio", action: "state", from: "Mia", sender: "c-mia", team: "web", state: "working" })).toEqual(ok({ cmd: "agent.remote", to: "Rio", action: "state", from: "Mia", sender: "c-mia", team: "web", state: "working" }));
    expect(bad({ ...take, task: 0 })).toBe(true);
    expect(bad({ ...take, status: "gone" })).toBe(true);
    expect(bad({ cmd: "agent.remote", to: "Rio", action: "state", from: "Mia", sender: "c-mia", team: "web", state: "asleep" })).toBe(true);
    expect(bad({ cmd: "agent.remote", to: "Rio", action: "state", from: "Mia", sender: "c-mia", state: "on" })).toBe(true);
    expect(bad({ cmd: "agent.remote", to: "Mia", action: "join", from: "Rio", sender: "c-rio" })).toBe(true);
    for (const cmd of ["team.member.add", "team.member.remove"]) expect(parse({ cmd, team: "web", computer: "c-mac", agent: "c-mia" })).toEqual(ok({ cmd, team: "web", computer: "c-mac", agent: "c-mia" }));
    expect(bad({ cmd: "team.member.add", team: "web", computer: "c-mac", agent: "Mia on Mac" })).toBe(true);
    expect(bad({ cmd: "team.member.add", team: "web", computer: "../x", agent: "Mia" })).toBe(true);
  });
});

describe("teams", () => {
  test("a team's tasks and feed are asked by its name; the person speaks in the team; team memory has no command of its own", () => {
    for (const cmd of ["team.tasks", "team.feed"]) { expect(parse({ cmd, team: "web" })).toEqual(ok({ cmd, team: "web" })); expect(bad({ cmd, team: "../x" })).toBe(true); }
    expect(parse({ cmd: "team.say", team: "web", text: "@Mia check the login page" })).toEqual(ok({ cmd: "team.say", team: "web", text: "@Mia check the login page" }));
    expect(bad({ cmd: "team.say", team: "web", text: "" })).toBe(true);
    for (const cmd of ["team.memory", "team.memory.answer"]) expect(bad({ cmd, team: "web", id: "n1", accept: true })).toBe(true);
  });
  test("the person adds a task, edits it, assigns it and deletes it by status", () => {
    const add = { cmd: "team.task.add", team: "web", subject: "Build the page", body: "Use the tokens.", owner: "c-mia", blockedBy: [1, 2] };
    expect(parse(add)).toEqual(ok(add));
    expect(bad({ ...add, subject: "" })).toBe(true);
    expect(bad({ ...add, blockedBy: [0] })).toBe(true);
    const edit = { cmd: "team.task.update", team: "web", number: 3, subject: "Build it", status: "deleted", owner: "" };
    expect(parse(edit)).toEqual(ok(edit));
    expect(bad({ ...edit, status: "gone" })).toBe(true);
    expect(bad({ ...edit, number: -1 })).toBe(true);
    expect(bad({ cmd: "team.task.update", team: "web", number: 3 })).toBe(true);
  });
  test("a member on another computer can own a task; a name with markup or an empty one cannot", () => {
    const remote = "away:c-mac:Mia";
    expect(parse({ cmd: "team.task.add", team: "web", subject: "x", owner: remote })).toEqual(ok({ cmd: "team.task.add", team: "web", subject: "x", owner: remote }));
    expect(parse({ cmd: "team.task.update", team: "web", number: 1, owner: remote })).toEqual(ok({ cmd: "team.task.update", team: "web", number: 1, owner: remote }));
    for (const owner of ["away:c-mac:", "away::Mia", "away:../x:Mia", "away:c-mac:Mia on Mac", `away:c-mac:${"x".repeat(81)}`]) expect(bad({ cmd: "team.task.add", team: "web", subject: "x", owner })).toBe(true);
    expect(awayAgentOf(awayAgentId("c-mac", "conversation-7"))).toEqual({ computer: "c-mac", id: "conversation-7" });
    expect(awayAgentOf("conversation-1")).toBeUndefined();
  });
});

describe("who wrote a prompt", () => {
  test("a prompt may say the model wrote it, never that the person did", () => {
    const model = parse({ cmd: "prompt", text: "hi", writer: "model" });
    expect(model.ok && model.value).toMatchObject({ cmd: "prompt", writer: "model" });
    expect(parse({ cmd: "prompt", text: "hi", writer: "person" }).ok).toBe(false);
    const plain = parse({ cmd: "prompt", text: "hi" });
    expect(plain.ok && "writer" in plain.value).toBe(false);
  });
});
