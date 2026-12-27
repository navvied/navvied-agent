import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EngineEvent } from "@navvied/protocol";
import { hubMenus } from "../src/commands/hub-menus.ts";
import { fakeIO, remove, tempDir } from "./helpers.ts";

const dirs: string[] = [];
afterAll(() => { dirs.forEach(remove); });

type Sent = { cmd: string; [k: string]: unknown };

const rig = (picks: number[], answers: (cmd: Sent) => EngineEvent | undefined) => {
  const f = fakeIO({ interactive: true });
  const asked: { title: string; rows: string[] }[] = [];
  f.io.choose = async (title, rows) => { asked.push({ title, rows: rows.map((r) => `${r.label}${r.hint ? ` | ${r.hint}` : ""}`) }); return picks.shift(); };
  const sent: Sent[] = [], said: string[] = [];
  const menus = hubMenus({
    io: f.io, toHub: (cmd, reply) => { sent.push(cmd as Sent); const e = answers(cmd as Sent); if (e) reply(e); }, replied: () => undefined,
    say: (t: string) => { said.push(t); }, marker: () => undefined, busy: () => false, computers: async () => [], switching: () => undefined,
  });
  return { menus, asked, sent, said };
};

describe("the terminal follows the web's flow", () => {
  test("/export offers Markdown and JSON, asks the computer for the file and saves it in the folder", async () => {
    const dir = tempDir();
    dirs.push(dir);
    const r = rig([1], (c) => (c.cmd === "export" ? { ev: "exported", id: String(c.id), format: c.format as "json", name: "navvied-talk-2026-12-24.json", text: "{}\n" } : undefined));
    await r.menus.export("c1", "", dir);
    expect(r.asked).toEqual([{ title: "Export as?", rows: ["Markdown", "JSON"] }]);
    expect(r.sent).toEqual([{ cmd: "export", id: "c1", format: "json" }]);
    expect(readFileSync(join(dir, "navvied-talk-2026-12-24.json"), "utf8")).toBe("{}\n");
    expect(r.said).toEqual([`✓ Saved to ${join(dir, "navvied-talk-2026-12-24.json")}`]);
  });

  test("/export md skips the list; with no conversation open nothing is asked", async () => {
    const dir = tempDir();
    dirs.push(dir);
    const r = rig([], (c) => (c.cmd === "export" ? { ev: "exported", id: String(c.id), format: "markdown", name: "a.md", text: "# a\n" } : undefined));
    await r.menus.export("c1", "md", dir);
    expect([r.asked, r.sent]).toEqual([[], [{ cmd: "export", id: "c1", format: "markdown" }]]);
    const none = rig([], () => undefined);
    await none.menus.export(null, "", dir);
    expect([none.sent, none.said]).toEqual([[], ["There is no conversation open yet."]]);
  });

  test("/import lists the other agents with how many are new, and brings in the one picked", async () => {
    const r = rig([0], (c) => (c.cmd === "import.sources" ? { ev: "import.sources", items: [{ id: "other", name: "Other agent", count: 3 }] } : undefined));
    await r.menus.import();
    expect(r.asked).toEqual([{ title: "Bring in from where?", rows: ["Other agent | 3 conversations"] }]);
    expect(r.sent).toEqual([{ cmd: "import.sources" }, { cmd: "import", from: "other" }]);
    r.menus.onEvent({ ev: "imported", count: 2, from: "Other agent", notKept: 1 });
    expect(r.said).toEqual(["✓ Brought in 2 from Other agent. 1 not kept. /resume lists them."]);
  });

  test("/resume offers Stop last on a conversation while it works, so the other rows keep their numbers, and it stops that turn as the Agents screen does; an idle one has no Stop", async () => {
    const r = rig([0, 9], () => undefined);
    await r.menus.conversations([{ id: "c1", title: "Fix the footer", updated: Date.now(), messages: 4, running: true }]);
    expect(r.asked[1]).toEqual({ title: "Fix the footer", rows: ["Open it and keep going", "Pin to the top", "Rename", "Mark as unread", "Mark as done", "Fork | a copy to go another way with", "Archive", "Move to another computer… | copy keeps it here too", "Delete", "Stop"] });
    expect(r.sent).toEqual([{ cmd: "agent.stop", id: "c1" }]);
    const idle = rig([0], () => undefined);
    await idle.menus.conversations([{ id: "c2", title: "Quiet", updated: Date.now(), messages: 1 }]);
    expect(idle.asked[1]!.rows).not.toContain("Stop");
  });

  test("/import with no other agent to bring in from goes on as before, to the cloud", async () => {
    const r = rig([], (c) => (c.cmd === "import.sources" ? { ev: "import.sources", items: [] } : undefined));
    await r.menus.import();
    expect([r.asked, r.sent]).toEqual([[], [{ cmd: "import.sources" }, { cmd: "import" }]]);
  });
});
