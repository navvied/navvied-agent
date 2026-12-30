import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, linkSync, lstatSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { HOOK_MS, hook, removeTree } from "../../protocol/test/support/cleanup.ts";
import { shippedEval } from "../../protocol/test/support/shipped.ts";
import { TELLING_WRITER, expectSavingContract, writersTold } from "../../protocol/test/support/saving-contract.ts";
import { appendLine, flushed, onStateWritten, writeAllAtomically, writeAtomically } from "../src/state-file.ts";
import { NotSaved } from "../src/file-lock.ts";
import { STATE_WORDS } from "../src/state-words.ts";

const dir = mkdtempSync(join(tmpdir(), "navvied-state-"));
afterAll(hook("state-file removes what it made", async () => { await removeTree(dir); }), HOOK_MS);
const ownerOnly = (path: string): void => { if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600); };

describe("a state file is replaced, never rewritten in place", () => {
  test("a new file can be read by its owner alone; a reader of the old file keeps the old whole text", () => {
    const file = join(dir, "state.json"), earlier = join(dir, "earlier.json");
    writeAtomically(file, "one");
    ownerOnly(file);
    linkSync(file, earlier);
    writeAtomically(file, "two");
    expect([readFileSync(earlier, "utf8"), readFileSync(file, "utf8")]).toEqual(["one", "two"]);
    ownerOnly(file);
  });

  test("lines added one after another are all there at once, and once they are flushed no file is held", async () => {
    const file = join(dir, "log.jsonl"), lines = Array.from({ length: 50 }, (_, i) => `${i}\n`);
    for (const line of lines) appendLine(file, line);
    expect(readFileSync(file, "utf8")).toBe(lines.join(""));
    await flushed();
    if (process.platform === "linux") expect(readdirSync("/proc/self/fd").filter((fd) => { try { return readlinkSync(`/proc/self/fd/${fd}`) === file; } catch { return false; } })).toEqual([]);
    ownerOnly(file);
  });

  test("a write that fails leaves the old text and no half file behind", () => {
    const folder = mkdtempSync(join(dir, "fails-")), file = join(folder, "state.json");
    writeAtomically(file, "kept");
    expect(() => writeAtomically(file, 42 as unknown as string)).toThrow();
    expect(readFileSync(file, "utf8")).toBe("kept");
    expect(readdirSync(folder)).toEqual(["state.json"]);
  });

  test.skipIf(process.platform === "win32")("a link stays a link: what it points at is what changes", () => {
    const real = join(dir, "real.json"), link = join(dir, "link.json");
    writeFileSync(real, "before");
    symlinkSync("real.json", link);
    writeAtomically(link, "after");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(real, "utf8")).toBe("after");
  });

  test.skipIf(process.platform === "win32")("a save that happened is never told as a failure, and one that did not happen is told as not saved", () => {
    const hidden = mkdtempSync(join(dir, "unlisted-")), file = join(hidden, "state.json");
    writeAtomically(file, "before");
    chmodSync(hidden, 0o300);
    try {
      expect(() => writeAtomically(file, "after")).not.toThrow();
    } finally { chmodSync(hidden, 0o700); }
    expect(readFileSync(file, "utf8")).toBe("after");
    chmodSync(hidden, 0o500);
    try {
      let refused: unknown;
      try { writeAtomically(file, "never"); } catch (e) { refused = e; }
      expect(refused).toBeInstanceOf(NotSaved);
      expect((refused as Error).message).toContain("was not saved");
      expect((refused as Error).message).not.toContain(".tmp");
    } finally { chmodSync(hidden, 0o700); }
    expect(readFileSync(file, "utf8")).toBe("after");
  });

  test.skipIf(process.platform === "win32")("a new file the person also works on gets the mode the person's own programs would give it", () => {
    for (const mask of [0o077, 0o022, 0o002]) {
      const before = process.umask(mask);
      try {
        const ours = join(dir, `new-${mask}.md`), theirs = join(dir, `plain-${mask}.md`);
        writeAtomically(ours, "a", { mode: "kept" });
        writeFileSync(theirs, "a");
        expect(statSync(ours).mode & 0o777).toBe(statSync(theirs).mode & 0o777);
      } finally { process.umask(before); }
    }
  });

  test.skipIf(process.platform === "win32")("a file the person also works on keeps the mode it has", () => {
    const file = join(dir, "notes.md");
    writeFileSync(file, "a", { mode: 0o640 });
    const mode = statSync(file).mode & 0o777;
    writeAtomically(file, "b", { mode: "kept" });
    expect(statSync(file).mode & 0o777).toBe(mode);
  });
});

const ROOT = join(import.meta.dir, "..", "..");
const WRITE = /\b(writeFileSync|writeFile|writeSync|renameSync|rename|appendFileSync|appendFile|createWriteStream|copyFileSync|copyFile|cpSync|cp|truncateSync|ftruncateSync|truncate)\(\s*([^,()]*(?:\([^()]*\))?)|\bBun\s*\.\s*(write)\(\s*([^,()]*)|\.\s*writer\(\)|\b(openSync|open)\(\s*([^,()]*),\s*[^)]*?(?:["'](?:w|a|r\+)[x+]?["']|O_(?:WRONLY|RDWR|CREAT))/g;
const writesIn = (source: string): string[] => [...source.matchAll(WRITE)].map((m) => `${m[1] ?? (m[3] ? `Bun.${m[3]}` : m[5] ?? "writer")} ${(m[2] ?? m[4] ?? m[6] ?? "").trim()}`);

const WRITES_SOMETHING_OTHER_THAN_STATE: Record<string, string[]> = {
  "cli/src/archive.ts": ["writeSync fd"],
  "cli/src/checkers.ts": ["renameSync into"],
  "cli/src/commands/a2a.ts": ["appendFileSync path"],
  "cli/src/engine-log.ts": ["appendFileSync engineLogPath(env)", "writeSync ERROR_OUTPUT"],
  "cli/src/commands/update.ts": ["writeFileSync staged", "renameSync staged", "renameSync aside", "renameSync exe"],
  "cli/src/sent-file.ts": ["writeFileSync path"],
  "cli/src/copy-renewal.ts": ["rename from: string", "renameSync from", "cpSync join(root, path)", "cpSync join(admin, MODULES)", "rename join(from, path)", "renameSync join(to, path)", "rename root", "rename fresh", "renameSync aside", "renameSync fresh"],
  "cli/src/computer-use/check.ts": ["writeFileSync reportAt", "appendFileSync reportAt", "writeFileSync listing"],
  "cli/src/computer-use/drive.ts": ["writeFileSync reportAt", "appendFileSync reportAt"],
  "cli/src/download.ts": ["open part", "rename part"],
  "cli/src/export-file.ts": ["writeFileSync path"],
  "cli/src/media-install.ts": ["renameSync staging"],
  "engine/src/attachments.ts": ["writeFileSync path"],
  "stream-engine/src/mcp-config-file.ts": ["writeFileSync path"],
  "engine/src/folder-copies.ts": ["copyFileSync this.#fileOf(copy)", "copyFileSync path"],
  "engine/src/jobs.ts": ["writeFileSync job.file", "openSync job.file", "truncateSync job.file"],
  "engine/src/media/local.ts": ["writeFileSync input"],
  "engine/src/named-agents.ts": ["renameSync from"],
  "engine/src/person-shell.ts": ["writeFileSync theirs", "writeFileSync file"],
  "engine/src/plugin-pack.ts": ["writeFileSync path", "renameSync target", "renameSync s.staged", "renameSync backup"],
  "engine/src/replace-file.ts": ["renameSync from", "renameSync from"],
  "engine/src/sandbox/index.ts": ["writeFileSync file", "writeFileSync path"],
  "engine/src/sandbox/handshake.ts": ["writeSync go", "writeSync fd"],
  "engine/src/sandbox/lookout.ts": ["writeFileSync shim", "openSync ask", "writeFileSync join(dir, `o.${id}`)", "writeFileSync join(dir, `x.${id}`)", "writeFileSync join(dir, `e.${id}`)"],
  "engine/src/skill-book.ts": ["appendFileSync this.roots.ledger"],
  "engine/src/tools/browser/session.ts": ["renameSync join(this.#folder, d.guid)"],
  "engine/src/tools/execute-code.ts": ["writeFileSync join(dir, \"navvied_tools.py\")"],
  "engine/src/tools/util.ts": ["writeFileSync file", "openSync this.file", "writeSync this.#fd!"],
  "engine/src/zip-unpack.ts": ["writeFileSync path"],
  "eval/src/kept.ts": ["cpSync join(folder, WORKSPACE)"],
};
const sources = (at: string): string[] => readdirSync(at, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(at, e.name)) : e.name.endsWith(".ts") ? [join(at, e.name)] : []));

const NAMES_WRITES_TO_LOOK_FOR_THEM = ["engine/src/taint-code.ts"];
const productFiles = (): string[] => [...["engine", "cli", "stream-engine", "protocol"].flatMap((p) => sources(join(ROOT, p, "src"))), ...shippedEval(ROOT)].filter((f) => !f.endsWith("web-assets.ts") && !f.endsWith("state-file.ts"));
const UNMISTAKABLE = "writeFileSync|writeFile|writeSync|renameSync|appendFileSync|appendFile|createWriteStream|copyFileSync|copyFile|cpSync|truncateSync|ftruncateSync";
const IMPORTS = /^import\s[\s\S]*?from\s+["'][^"']+["'];?/gm;
const RENAMED = new RegExp(`\\b(?:${UNMISTAKABLE}|rename|cp|truncate)\\s+as\\s+\\w+`, "g");
const NOT_CALLED = new RegExp(`\\b(?:${UNMISTAKABLE})\\b(?!\\s*\\()`, "g");
const hiddenWritesIn = (source: string): string[] => [
  ...[...source.matchAll(IMPORTS)].flatMap((statement) => statement[0].match(RENAMED) ?? []),
  ...(source.replace(IMPORTS, "").match(NOT_CALLED) ?? []),
];

const WRITERS = 8, CHANGES_EACH = 25;

describe("files saved together", () => {
  test("every file is written, each folder is flushed once after the last rename, and each file is announced", () => {
    const at = mkdtempSync(join(dir, "together-")), flushed: string[] = [], heard: string[] = [];
    const stop = onStateWritten((path) => { if (path.startsWith(at)) heard.push(relative(at, path)); });
    try { writeAllAtomically([{ path: join(at, "notes.md"), data: "a" }, { path: join(at, "notes.undo.json"), data: "[]" }, { path: join(at, "other", "x.json"), data: "{}" }], (target) => { flushed.push(relative(at, target)); }); } finally { stop(); }
    expect([readFileSync(join(at, "notes.md"), "utf8"), readFileSync(join(at, "notes.undo.json"), "utf8"), readFileSync(join(at, "other", "x.json"), "utf8")]).toEqual(["a", "[]", "{}"]);
    expect(flushed).toEqual(["notes.undo.json", join("other", "x.json")]);
    expect(heard).toEqual(["notes.md", "notes.undo.json", join("other", "x.json")]);
  });

  test("a file that cannot be written stops the rest, and what was written before it is still flushed and announced", () => {
    const at = mkdtempSync(join(dir, "together-")), flushed: string[] = [], heard: string[] = [];
    writeFileSync(join(at, "blocked"), "a file where a folder is needed");
    const stop = onStateWritten((path) => { if (path.startsWith(at)) heard.push(relative(at, path)); });
    try { expect(() => writeAllAtomically([{ path: join(at, "notes.md"), data: "a" }, { path: join(at, "blocked", "x.json"), data: "{}" }, { path: join(at, "after.json"), data: "{}" }], (target) => { flushed.push(relative(at, target)); })).toThrow(); } finally { stop(); }
    expect(flushed).toEqual(["notes.md"]);
    expect(heard).toEqual(["notes.md"]);
    expect(readdirSync(at).sort()).toEqual(["blocked", "notes.md"]);
  });
});

describe("many programs change one state file at the same moment", () => {
  test("the file stays whole, every change a program was told is saved is there exactly once, and every other change was refused with words, never lost in silence", async () => {
    const folder = mkdtempSync(join(dir, "writers-")), file = join(folder, "state.json"), script = join(folder, "writer.ts");
    writeFileSync(script, `import { existsSync, readFileSync } from "node:fs";\nimport { NotSaved } from ${JSON.stringify(join(import.meta.dir, "..", "src", "file-lock.ts"))};\nimport { lockedChange, writeAtomically } from ${JSON.stringify(join(import.meta.dir, "..", "src", "state-file.ts"))};\n${TELLING_WRITER}const file = process.argv[2]!;\nfor (let i = 0; i < ${CHANGES_EACH}; i++) {\n  const change = \`\${process.argv[3]}-\${i}\`;\n  tell(change, () => { try { lockedChange(file, () => { const seen: string[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []; writeAtomically(file, JSON.stringify([...seen, change])); }); return undefined; } catch (error) { if (!(error instanceof NotSaved)) throw error; return error.message; } });\n}\n`);
    const told = await writersTold(script, (w) => [file, `w${w}`], WRITERS);
    expectSavingContract(told, JSON.parse(readFileSync(file, "utf8")) as string[], WRITERS * CHANGES_EACH, STATE_WORDS.notSaved("state.json", STATE_WORDS.anotherIsSaving));
    expect(readdirSync(folder).sort()).toEqual(["state.json", "writer.ts"]);
  }, 60_000);
});

describe("one way to save state", () => {
  test("the check itself sees every way of writing a file", () => {
    const ways = ['writeFileSync(a, b)', 'await writeFile(a, b)', 'writeSync(fd, b)', 'renameSync(a, b)', 'appendFileSync(a, b)', 'createWriteStream(a)', 'copyFileSync(a, b)', 'cpSync(a, b)', 'await cp(a, b)', 'truncateSync(a)', 'await Bun.write(a, b)', 'openSync(a, "w")', "openSync(a, 'wx', 0o600)", 'await open(a, "a")', 'openSync(a, constants.O_WRONLY | constants.O_CREAT)'];
    expect(ways.filter((code) => writesIn(code).length !== 1)).toEqual([]);
    expect(['readFileSync(a)', 'openSync(a, "r")', 'Bun.file(a)', 'writeAtomically(a, b)'].filter((code) => writesIn(code).length)).toEqual([]);
  });

  const HIDDEN = ['import { writeFileSync as save } from "node:fs";', "const keep = fs.writeFileSync;", 'fs["writeFileSync"](a, b)', "use(renameSync)", "const { appendFile: add } = fs;"];

  test("the check also sees a write kept for later, renamed, reached by its name in text, or made through a writer", () => {
    expect(HIDDEN.filter((code) => !hiddenWritesIn(code).length)).toEqual([]);
    expect(writesIn("Bun.file(p).writer()")).toHaveLength(1);
    expect(['import { writeFileSync } from "node:fs";\nwriteFileSync(a, b);', "rename(a)", "const cp = 1;"].filter((code) => hiddenWritesIn(code).length)).toEqual([]);
  });

  test("no file of the product keeps a way of writing under another name", () => {
    const hidden = productFiles().filter((f) => !NAMES_WRITES_TO_LOOK_FOR_THEM.includes(relative(ROOT, f).replaceAll("\\", "/"))).flatMap((f) => hiddenWritesIn(readFileSync(f, "utf8")).map((found) => `${relative(ROOT, f)}: ${found}`));
    expect(hidden).toEqual([]);
  });

  test("no file of the product writes by itself, beyond the writes listed here, each by what it writes to, none of them state: a new one must go through writeAtomically", () => {
    const found = Object.fromEntries(productFiles()
      .map((f): [string, string[]] => [relative(ROOT, f).replaceAll("\\", "/"), writesIn(readFileSync(f, "utf8"))])
      .filter(([, writes]) => writes.length));
    expect(found).toEqual(WRITES_SOMETHING_OTHER_THAN_STATE);
  });
});
