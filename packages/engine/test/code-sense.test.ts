import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { CodeSense } from "../src/code/index.ts";
import { Sandbox } from "../src/sandbox/index.ts";
import { HOOK_MS, cleanupAll, prompt, rig, until } from "./helpers.ts";

const TYPESCRIPT = dirname(dirname(Bun.resolveSync("typescript/lib/tsserver.js", import.meta.dir)));
const dirs: string[] = [], open: CodeSense[] = [];
afterAll(async () => { for (const c of open) c.close(); await cleanupAll(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); }, HOOK_MS);

const A = "export function login(user: string) { return user.length; }\nexport class Box { size = 1; grow() { return this.size; } }\n";
const B = 'import { login } from "./a";\n\nexport const n: number = login("x");\n';

function typescriptProject(dir: string): void {
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "node_modules"), { recursive: true });
  symlinkSync(TYPESCRIPT, join(dir, "node_modules", "typescript"), "junction");
  writeFileSync(join(dir, "tsconfig.json"), '{"compilerOptions":{"strict":true,"module":"esnext","moduleResolution":"bundler","noEmit":true},"include":["src"]}');
  writeFileSync(join(dir, "src", "a.ts"), A);
  writeFileSync(join(dir, "src", "b.ts"), B);
}
const fresh = (): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), "navvied-code-"))); dirs.push(d); return d; };
const unconfined = new Sandbox({ setting: () => ({ on: false, network: true }) });
const sense = (cwd: string, o: { trusted?: boolean; waitMs?: number; unusedMs?: number } = {}): CodeSense => { const c = new CodeSense({ cwd, sandbox: unconfined, trusted: () => o.trusted !== false, waitMs: o.waitMs ?? 60_000, unusedMs: o.unusedMs }); open.push(c); return c; };

describe("the project's own TypeScript, with nothing installed", () => {
  test("a change is told the errors it brought in the files that use it, only new ones, and none once it is put right", async () => {
    const d = fresh();
    typescriptProject(d);
    writeFileSync(join(d, "src", "old.ts"), 'import { login } from "./a";\nexport const wrong: string = login("x");\n');
    const code = sense(d), a = join(d, "src", "a.ts");
    const renamed = A.replace("login", "signIn");
    const said = await code.changed(a, A, renamed);
    expect(said).toContain("src/b.ts:1: Module '\"./a\"' has no exported member 'login'.");
    expect(said).toContain("Fix them before you go on.");
    expect(await code.changed(a, renamed, A)).not.toContain("src/b.ts");
    const typed = await code.changed(a, A, A.replace("user.length", "user"));
    expect(typed).toContain("src/b.ts:3: Type 'string' is not assignable to type 'number'.");
    expect(typed).not.toContain("old.ts");
    expect(await code.changed(a, A, `${A}// a note\n`)).toBe("");
  }, 60_000);

  test("a file changed or deleted by a command is judged as it is now, not as it was when it was last looked at", async () => {
    const d = fresh();
    typescriptProject(d);
    const code = sense(d), a = join(d, "src", "a.ts"), b = join(d, "src", "b.ts"), c = join(d, "src", "c.ts");
    expect(await code.changed(a, A, `${A}// a note\n`)).toBe("");
    writeFileSync(a, `// moved down\n${A}export const added = 1;\n`);
    const uses = 'import { added, login } from "./a";\n\nexport const n: number = login("x") + added;\n';
    expect(await code.changed(b, B, uses)).toBe("");
    writeFileSync(b, uses);
    const [login] = await code.find("login");
    expect(code.shown(login!)).toBe("src/a.ts:2");
    writeFileSync(c, "export const c = 1;\n");
    expect(await code.changed(c, "", "export const c = 1;\n")).toBe("");
    rmSync(c);
    expect(await code.changed(b, uses, `${uses}export { c } from "./c";\n`)).toContain("Cannot find module './c'");
  }, 60_000);

  test("a thing is found by its name, with its uses, and a file by what it holds", async () => {
    const d = fresh();
    typescriptProject(d);
    const code = sense(d), a = join(d, "src", "a.ts");
    code.saw(a);
    const [login, ...others] = await code.find("login");
    expect(others).toEqual([]);
    expect([code.shown(login!), login!.kind]).toEqual(["src/a.ts:1", "function"]);
    expect((await code.usesOf([login!]))[0]!.map((u) => code.shown(u))).toEqual(expect.arrayContaining(["src/b.ts:1", "src/b.ts:3"]));
    expect((await code.inside(a)).map((p) => `${p.line} ${p.kind} ${p.name}`)).toEqual(expect.arrayContaining(["1 function login", "2 class Box", "2 method Box.grow"]));
  }, 60_000);

  test("it is not started where nothing holds it and the folder is not trusted, nor without a TypeScript in the project", async () => {
    const d = fresh();
    typescriptProject(d);
    expect(await sense(d, { trusted: false }).changed(join(d, "src", "a.ts"), A, A.replace("user.length", "user"))).toBe("");
    const bare = fresh();
    writeFileSync(join(bare, "a.ts"), A);
    expect(await sense(bare).changed(join(bare, "a.ts"), A, A.replace("user.length", "user"))).toBe("");
  });

  test("an answer that comes late is kept for the next step; one that is not used for long is stopped, and starts again when needed", async () => {
    const d = fresh();
    typescriptProject(d);
    const code = sense(d, { waitMs: 0, unusedMs: 50 }), a = join(d, "src", "a.ts");
    expect(await code.changed(a, A, A.replace("login", "signIn"))).toBe("");
    await code.settled(30_000);
    let late = "";
    await until(() => { late += code.late(); return late !== ""; });
    expect(late).toContain("src/b.ts:1:");
    expect(code.late()).toBe("");
    await new Promise((done) => setTimeout(done, 200));
    await code.changed(a, A, A.replace("user.length", "user"));
    await code.settled(30_000);
    await until(() => { late += code.late(); return late.includes("src/b.ts:3:"); });
  }, 60_000);
});

describe("in a conversation", () => {
  test("the model is told of the errors its edit brought, and finds a name by what it is; the tools stay the same from the first request to the last", async () => {
    const plan = [
      { name: "Read", args: { file_path: "src/a.ts" } },
      { name: "Edit", args: { file_path: "src/a.ts", old_string: "function login", new_string: "function signIn" } },
      { name: "Grep", args: { pattern: "signIn", output_mode: "symbol" } },
      { name: "Grep", args: { pattern: ".", path: "src/a.ts", output_mode: "symbol" } },
    ];
    const r = rig((_q, n) => (plan[n] ? { calls: [plan[n]!] } : { text: "ok" }), { trusted: () => true });
    typescriptProject(r.dir);
    await r.turn(prompt("rename login", { mode: "bypass" }), 60_000);
    await r.turn(prompt("and now?", { mode: "bypass" }), 60_000);
    const sent = JSON.stringify(r.provider.requests.at(-1)!.messages);
    expect(sent).toContain("src/b.ts:1: Module ");
    expect(sent).toContain("function signIn, defined at src/a.ts:1");
    expect(sent).toContain("class Box");
    for (const q of r.provider.requests) expect(q.tools).toEqual(r.provider.requests[0]!.tools);
    expect(readFileSync(join(r.dir, "src", "a.ts"), "utf8")).toContain("signIn");
    r.cleanup();
  }, 90_000);
});

const FAKE = `
let held = Buffer.alloc(0), broken = process.env.FAKE_BROKEN === "1";
const send = (m) => { const b = JSON.stringify({ jsonrpc: "2.0", ...m }); process.stdout.write("Content-Length: " + Buffer.byteLength(b) + "\\r\\n\\r\\n" + b); };
const look = (d) => send({ method: "textDocument/publishDiagnostics", params: { uri: d.uri, version: d.version, diagnostics: (d.text ?? "").split("\\n").flatMap((l, line) => l.includes("bad") ? [{ range: { start: { line, character: 0 } }, severity: 1, message: "bad é thing" }] : l.includes("meh") ? [{ range: { start: { line, character: 0 } }, severity: 2, message: "only a warning" }] : []) } });
const take = (m) => {
  if (m.method === "initialize") { send({ id: 900, method: "workspace/configuration", params: { items: [{}] } }); send({ id: m.id, result: { capabilities: {} } }); }
  if (m.method === "textDocument/didOpen") look(m.params.textDocument);
  if (m.method === "textDocument/didChange") look({ ...m.params.textDocument, text: m.params.contentChanges[0].text });
  if (m.method === "textDocument/documentSymbol") send({ id: m.id, result: [{ name: "Run", kind: 12, selectionRange: { start: { line: 1, character: 5 } }, children: [{ name: "in", kind: 13, range: { start: { line: 2, character: 0 } } }] }] });
  if (m.method === "workspace/symbol") send({ id: m.id, result: [{ name: "Run", kind: 12, location: { uri: globalThis.root + "/m.go", range: { start: { line: 1, character: 5 } } } }] });
  if (m.method === "initialize") globalThis.root = m.params.rootUri;
  if (m.method === "textDocument/references") send({ id: m.id, result: [{ uri: m.params.textDocument.uri, range: { start: { line: 3, character: 0 } } }] });
};
process.stdin.on("data", (b) => { held = Buffer.concat([held, b]); for (;;) { const h = held.indexOf("\\r\\n\\r\\n"); if (h < 0) return; const n = +/Content-Length: (\\d+)/.exec(held.toString("latin1", 0, h))[1]; if (held.length < h + 4 + n) return; const m = JSON.parse(held.toString("utf8", h + 4, h + 4 + n)); held = held.subarray(h + 4 + n); if (broken) process.exit(1); take(m); } });
`;

describe.skipIf(process.platform === "win32")("a language server that is on the computer", () => {
  const withServer = async (broken: boolean, work: (code: CodeSense, file: string) => Promise<void>): Promise<void> => {
    const d = fresh(), bin = join(d, "bin"), kept = process.env.PATH;
    mkdirSync(bin);
    writeFileSync(join(d, "fake.js"), FAKE);
    writeFileSync(join(bin, "gopls"), `#!/bin/sh\n${broken ? "export FAKE_BROKEN=1\n" : ""}exec ${process.execPath} ${join(d, "fake.js")}\n`);
    chmodSync(join(bin, "gopls"), 0o755);
    writeFileSync(join(d, "m.go"), "package m\nfunc Run() {}\n\nvar x = Run\n");
    process.env.PATH = `${bin}${delimiter}${kept}`;
    try { await work(sense(d), join(d, "m.go")); } finally { process.env.PATH = kept; }
  };

  test("tells the new errors of a change, not the old ones and not warnings, and answers by name", () => withServer(false, async (code, file) => {
    expect(await code.changed(file, "one\nbad old\n", "one\nbad old\nmeh\n")).toBe("");
    expect(await code.changed(file, "one\n", "one\ntwo\nbad\n")).toContain("m.go:3: bad é thing");
    const [run] = await code.find("Run");
    expect(code.shown(run!)).toBe("m.go:2");
    expect((await code.usesOf([run!]))[0]!.map((u) => [u.line, u.name])).toEqual([[4, "var x = Run"]]);
    expect((await code.inside(file)).map((p) => p.name)).toEqual(["Run", "Run.in"]);
  }), 30_000);

  test("that stops by itself holds nothing up and is not started again and again", () => withServer(true, async (code, file) => {
    const from = Date.now();
    expect(await code.changed(file, "a\n", "bad\n")).toBe("");
    expect(await code.changed(file, "a\n", "bad\n")).toBe("");
    expect(Date.now() - from).toBeLessThan(10_000);
    expect(existsSync(file)).toBe(true);
  }), 30_000);
});
