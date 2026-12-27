import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { HistoryItem } from "@navvied/protocol";
import { journalDir } from "../src/config.ts";
import { createHub } from "../src/commands/hub.ts";
import { EXPORT_KIND } from "../src/conversation-export.ts";
import { IMPORT_BATCH } from "../src/conversation-import.ts";
import { IMPORT_SOURCES, type ImportPlace } from "../src/presets.ts";
import { fakeIO, remove, startMockModel, stopEngines, tempDir, until } from "./helpers.ts";

type Got = { ev: string; [k: string]: unknown };
let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(async () => { await stopEngines(); mock.stop(); dirs.forEach(remove); });

const SECRET = "sk-abcdefghijklmnopqrstuvwxyz0123456789";
const put = (file: string, text: string): string => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); return file; };
const jsonl = (...records: object[]): string => `${records.map((r) => JSON.stringify(r)).join("\n")}\n`;
const linkedLines = IMPORT_SOURCES.find((s) => s.sessions?.({ home: "/h", cwd: "/w", folder: "/f", env: {}, windows: false }).some((p) => p.format === "tree-content"))!;

const setUp = (extra = 0) => {
  const state = tempDir(), work = tempDir(), outside = tempDir();
  dirs.push(state, work, outside);
  const env = { HOME: state, XDG_STATE_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
  const place: ImportPlace = { home: state, cwd: work, folder: state, env, windows: false };
  const root = linkedLines.sessions!(place)[0]!.root;
  put(join(root, "projects", "-w-app", "s1.jsonl"), jsonl(
    { type: "user", uuid: "u1", parentUuid: null, cwd: "/w/app", timestamp: "2026-01-05T10:00:00.000Z", message: { role: "user", content: `list files, my key is ${SECRET}` } },
    { type: "assistant", uuid: "a1", parentUuid: "u1", timestamp: "2026-01-05T10:00:01.000Z", message: { id: "m1", role: "assistant", content: [{ type: "text", text: "Checking." }, { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] } },
    { type: "user", uuid: "r1", parentUuid: "a1", timestamp: "2026-01-05T10:00:02.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: `a.txt\nTOKEN=${SECRET}` }] } },
    { type: "assistant", uuid: "a2", parentUuid: "r1", timestamp: "2026-01-05T10:00:03.000Z", message: { id: "m2", role: "assistant", content: [{ type: "text", text: "One file." }] } },
    { type: "ai-title", aiTitle: "List the files" },
  ));
  for (let i = 0; i < extra; i++) put(join(root, "projects", "-w-app", `many-${i}.jsonl`), jsonl(
    { type: "user", uuid: `u${i}`, parentUuid: null, cwd: "/w/app", timestamp: "2026-01-06T10:00:00.000Z", message: { role: "user", content: `task ${i}` } },
    { type: "assistant", uuid: `a${i}`, parentUuid: `u${i}`, timestamp: "2026-01-06T10:00:01.000Z", message: { id: `m${i}`, role: "assistant", content: [{ type: "text", text: "Done." }] } },
  ));
  symlinkSync(put(join(outside, "leak.jsonl"), jsonl({ type: "user", uuid: "u", message: { role: "user", content: "SECRET-FILE" } })), join(root, "projects", "-w-app", "leak.jsonl"));
  const hub = createHub({ json: false, yes: false, thinking: false, cwd: work } as never, fakeIO({ env }).io, { watch: false });
  const said: Got[] = [];
  hub.attach({ send: (line) => { said.push(JSON.parse(String(line))); } }, 0);
  const bare = ({ eid: _eid, seq: _seq, ...e }: Got): Got => e;
  const ask = async (cmd: object, ev: string): Promise<Got> => {
    const replies: Got[] = [];
    hub.command(JSON.stringify(cmd), (line) => { replies.push(JSON.parse(String(line))); });
    await until(() => replies.some((e) => e.ev === ev || e.ev === "error"));
    return bare(replies.find((e) => e.ev === ev || e.ev === "error")!);
  };
  const next = async (ev: string, after: number): Promise<Got> => { await until(() => said.slice(after).some((e) => e.ev === ev)); return bare(said.slice(after).find((e) => e.ev === ev)!); };
  return { env, hub, said, ask, next };
};

describe("bringing in the sessions another program saved on this computer", () => {
  test("more than one batch is brought in by itself, batch after batch, and told once with the whole count", async () => {
    const { hub, said, ask, next } = setUp(IMPORT_BATCH + 1);
    expect(await ask({ cmd: "import.sources" }, "import.sources")).toEqual({ ev: "import.sources", items: [{ id: linkedLines.id, name: linkedLines.name, count: IMPORT_BATCH + 2 }] });
    const at = said.length;
    hub.command(JSON.stringify({ cmd: "import", from: linkedLines.id }), () => undefined);
    expect(await next("imported", at)).toEqual({ ev: "imported", count: IMPORT_BATCH + 2, from: linkedLines.name, notKept: 1 });
    expect(await ask({ cmd: "import.sources" }, "import.sources")).toEqual({ ev: "import.sources", items: [] });
    expect(said.slice(at).filter((e) => e.ev === "imported")).toHaveLength(1);
    await hub.stop();
  }, 60_000);

  test("they are offered with how many are new, brought in once, kept with every secret hidden, listed as brought in from that program, and a link out of its folder is counted as not kept", async () => {
    const { env, hub, said, ask, next } = setUp();
    expect(await ask({ cmd: "import.sources" }, "import.sources")).toEqual({ ev: "import.sources", items: [{ id: linkedLines.id, name: linkedLines.name, count: 1 }] });

    let at = said.length;
    hub.command(JSON.stringify({ cmd: "import", from: linkedLines.id }), () => undefined);
    expect(await next("imported", at)).toEqual({ ev: "imported", count: 1, from: linkedLines.name, notKept: 1 });
    expect(await ask({ cmd: "import.sources" }, "import.sources")).toEqual({ ev: "import.sources", items: [] });

    at = said.length;
    hub.command(JSON.stringify({ cmd: "sessions" }), () => undefined);
    const listed = (await next("sessions", at)).items as { id: string; title: string; updated: number; imported?: string; project?: string }[];
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ title: "List the files", imported: linkedLines.name, project: "app", updated: Date.parse("2026-01-05T10:00:03.000Z") });
    const kept = readdirSync(journalDir(env)).map((n) => readFileSync(join(journalDir(env), n), "utf8")).join("");
    expect(kept).not.toContain(SECRET);
    expect(kept).not.toContain("SECRET-FILE");

    at = said.length;
    hub.command(JSON.stringify({ cmd: "import", from: linkedLines.id }), () => undefined);
    expect(await next("imported", at)).toEqual({ ev: "imported", count: 0, from: linkedLines.name, notKept: 1 });

    const md = await ask({ cmd: "export", id: listed[0]!.id, format: "markdown" }, "exported");
    expect(md).toMatchObject({ ev: "exported", id: listed[0]!.id, format: "markdown", name: expect.stringMatching(/^navvied-list-the-files-\d{4}-\d{2}-\d{2}\.md$/) });
    const text = String(md.text);
    expect(text).not.toContain(SECRET);
    expect(text).toContain("# List the files");
    expect(text).toContain(`Brought in from ${linkedLines.name}.`);
    expect(text).toContain("## You\n\nlist files, my key is [hidden]");
    expect(text).toContain("### Bash\n\nInput\n\n```json\n{\n  \"command\": \"ls\"\n}\n```\n\nOutput\n\n```\na.txt\nTOKEN=[hidden]\n```");
    expect(text).toContain("## Agent\n\nOne file.");

    const json = await ask({ cmd: "export", id: listed[0]!.id, format: "json" }, "exported");
    const back = JSON.parse(String(json.text)) as { kind: string; id: string; title: string; imported: string; items: HistoryItem[] };
    const journal = JSON.parse(readFileSync(join(journalDir(env), `${listed[0]!.id}.json`), "utf8")) as { items: HistoryItem[] };
    expect(back).toMatchObject({ kind: EXPORT_KIND, id: listed[0]!.id, title: "List the files", imported: linkedLines.name });
    expect(back.items).toEqual(journal.items);
    expect(back.items.map((i) => [i.k, i.text])).toEqual([["user", "list files, my key is [hidden]"], ["assistant", "Checking."], ["tool", "Bash"], ["assistant", "One file."]]);

    expect(await ask({ cmd: "export", id: "not-here", format: "json" }, "exported")).toEqual({ ev: "error", msg: "That conversation was not found on this computer." });
    at = said.length;
    hub.command(JSON.stringify({ cmd: "import", from: "nobody" }), () => undefined);
    expect(await next("error", at)).toEqual({ ev: "error", msg: "There is nothing to bring in from there." });
    await hub.stop();
  });
});
