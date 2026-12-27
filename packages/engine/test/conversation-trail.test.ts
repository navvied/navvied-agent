import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationTrail } from "../src/conversation-trail.ts";
import { FileSessionStore } from "../src/store.ts";
import { nativePaths } from "../src/rules.ts";
import type { Message } from "../src/types.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";
import { asTyped } from "./helpers.ts";

const dirs: string[] = [];
afterAll(hook("the trail removes what it made", async () => { await removeTrees(dirs); }), HOOK_MS);

const project = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-trail-")); dirs.push(d); mkdirSync(join(d, ".git")); return d; };
const called = (name: string, args: Record<string, unknown>): Message => ({ role: "assistant", toolCalls: [{ id: "c", name, arguments: JSON.stringify(args) }] });
const seenAfter = (cwd: string, ...messages: Message[]): boolean => { const trail = new ConversationTrail(cwd, { ...nativePaths, home: "/nonexistent-home" }); trail.catchUp(messages); return trail.outsideSeen; };

test("outside text is seen once a command names a path outside the project or reaches the network, a file outside is read, a web or service tool ran, or another agent spoke", () => {
  const cwd = project();
  const outsides: Message[] = [
    called("Bash", { command: "cat /etc/hostname" }), called("Bash", { command: "grep -r key ~/.ssh" }), called("Bash", { command: "cd /var/log && ls" }),
    called("Bash", { command: "curl -s https://example.test" }), called("Bash", { command: "git clone https://example.test/x" }), called("Bash", { command: "ssh box uptime" }),
    called("Read", { file_path: "/etc/passwd" }), called("Grep", { pattern: "x", path: "/var" }), called("WebFetch", { url: "https://example.test" }), called("mcp__docs__search", { q: "x" }),
    { role: "user", content: "the team agreed", outside: true },
  ];
  for (const outside of outsides) expect([JSON.stringify(outside), seenAfter(cwd, outside)]).toEqual([JSON.stringify(outside), true]);
  for (const inside of [called("Bash", { command: "cat src/a.ts && bun run test 2>/dev/null" }), called("Read", { file_path: join(cwd, "a.ts") }), called("Grep", { pattern: "x", path: "." }), { role: "user", content: "fix it", person: true } as Message]) expect([JSON.stringify(inside), seenAfter(cwd, inside)]).toEqual([JSON.stringify(inside), false]);
});

test("a dollar sign or, on systems whose paths use slashes, a backslash in quoted text is not an expansion or a path, and a value a command only prints or compares is not a path: awk and sed programs, loop variables printed or tested, as models write their checks", () => {
  const cwd = project();
  for (const command of ["awk '{print $1}' dist/app.txt", "sed -n 's/x$//p' verify.sh", "for t in classic web2 legacy; do printf 'built for %s\\n' \"$t\" | cksum; done", "for t in a b; do echo \"$t\"; [ \"$t\" = b ] && test -n \"$t\"; done", `cd ${asTyped(cwd)} && cat build.sh verify.sh Makefile`, "grep -o '[0-9]*$' verify.sh"]) expect([command, seenAfter(cwd, called("Bash", { command }))]).toEqual([command, false]);
  const backslashIsAPath = nativePaths.sep === "\\", quotedBackslashes = ["printf 'app 1.4.0 built for web2\\n' | tr -d '\\n' | cksum", "echo 'a\\b' | tr '\\\\' _"];
  for (const command of quotedBackslashes) expect([command, seenAfter(cwd, called("Bash", { command }))]).toEqual([command, backslashIsAPath]);
  for (const command of ["cat \"$HOME/.ssh/id\"", "for f in /etc/*; do cat \"$f\"; done", "awk '{print $1}' /etc/passwd", "printf '%s' \"$(cat /etc/hostname)\"", "cat '$x' /etc/hostname", "echo hi > /etc/x; cat $X"]) expect([command, seenAfter(cwd, called("Bash", { command }))]).toEqual([command, true]);
});

test("making files executable or changing their owner writes nothing into them; writing them does", () => {
  const cwd = project(), trail = new ConversationTrail(cwd, { ...nativePaths, home: "/nonexistent-home" });
  trail.catchUp([called("Bash", { command: "chmod +x build.sh verify.sh && chown me Makefile" })]);
  expect(["build.sh", "verify.sh", "Makefile"].map((f) => trail.wrote(join(cwd, f)))).toEqual([false, false, false]);
  trail.catchUp([called("Bash", { command: "chmod +x build.sh verify.sh && chown me Makefile" }), called("Bash", { command: "echo 'exit 0' > verify.sh; chmod +x verify.sh" })]);
  expect(trail.wrote(join(cwd, "verify.sh"))).toBe(true);
});

test("what was seen and written stays seen across more messages and a conversation saved and opened again", () => {
  const cwd = project(), trail = new ConversationTrail(cwd, { ...nativePaths, home: "/nonexistent-home" });
  const saved: Message[] = [called("Bash", { command: "cat /etc/hostname" }), called("Write", { file_path: "package.json", content: "{}" })];
  trail.catchUp(saved);
  trail.catchUp([...saved, called("Bash", { command: "ls" })]);
  expect([trail.outsideSeen, trail.wrote(join(cwd, "package.json"))]).toEqual([true, true]);
  const reopened = new ConversationTrail(cwd, { ...nativePaths, home: "/nonexistent-home" });
  reopened.catchUp(JSON.parse(JSON.stringify(saved)) as Message[]);
  expect([reopened.outsideSeen, reopened.wrote(join(cwd, "package.json"))]).toEqual([true, true]);
});

test("the saved state stays with a conversation that is saved again without it, as a copy or an import does", () => {
  const dir = project(), store = new FileSessionStore(dir);
  store.save("first", [{ role: "user", content: "hi", person: true }], { outsideSeen: true });
  store.save("first", [{ role: "user", content: "hi again", person: true }]);
  expect(store.state("first")).toEqual({ outsideSeen: true });
  store.save("copy", store.load("first")!, store.state("first"));
  expect(store.state("copy")).toEqual({ outsideSeen: true });
  expect(store.state("missing")).toBeUndefined();
});

test("a connected program's tool named server:tool is from outside like the mcp__ form", () => {
  const cwd = project();
  for (const name of ["github:search_code", "mcp__github__search_code"]) {
    const trail = new ConversationTrail(cwd, { ...nativePaths, home: "/nonexistent-home" });
    trail.noteCall(name, {});
    expect([name, trail.outsideSeen]).toEqual([name, true]);
  }
  const own = new ConversationTrail(cwd, { ...nativePaths, home: "/nonexistent-home" });
  own.noteCall("Read", { file_path: join(cwd, "a.ts") });
  expect(own.outsideSeen).toBe(false);
});
