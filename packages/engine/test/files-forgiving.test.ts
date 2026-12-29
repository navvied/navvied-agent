import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOOK_MS, cleanupAll, prompt, rig } from "./helpers.ts";

afterAll(cleanupAll, HOOK_MS);

type Call = [name: string, args: Record<string, unknown>];
const APP = "export function login(user: string, pass: string) {\n  const ok = check(user, pass);\n  if (!ok) return false;\n  return true;\n}\n";

function project() {
  let calls: Call[] = [], said: string[] = [];
  const r = rig((req) => {
    const last = req.messages.at(-1);
    if (last?.role === "tool") said.push(String(last.content));
    const next = calls.shift();
    return next ? { calls: [{ name: next[0], args: next[1] }] } : { text: "ok" };
  });
  mkdirSync(join(r.dir, "src", "deep"), { recursive: true });
  writeFileSync(join(r.dir, "src", "app.ts"), APP);
  const run = async (...list: Call[]): Promise<string[]> => { calls = list; said = []; await r.turn(prompt("go", { mode: "bypass" })); return said; };
  const text = (file: string): string => readFileSync(join(r.dir, file), "utf8");
  return { r, run, text, at: (file: string): string => join(r.dir, file) };
}

describe("a path written a little wrong", () => {
  test("is the file it means: quotes, a file address, @, a diff's a/, a leading slash, another slash, spaces, a line number, other case, only the name, a wrong folder before it", async () => {
    const p = project();
    const ways = ["@src/app.ts", "a/src/app.ts", "/src/app.ts", `"${p.at("src/app.ts")}"`, `file://${p.at("src/app.ts")}`, "src/App.ts", "app.ts", "src/app.ts ", "src/app.ts:3", "/home/someone/project/src/app.ts", ...(process.platform === "win32" ? [] : ["src\\app.ts"])];
    for (const way of ways) expect([way, (await p.run(["Read", { file_path: way }]))[0]]).toEqual([way, expect.stringContaining("export function login")]);
    expect((await p.run(["Read", { file_path: "app.ts" }]))[0]).toStartWith("[app.ts is at src/app.ts]\n");
    p.r.cleanup();
  });

  test("that could be several files, or none, names the likely ones and opens nothing", async () => {
    const p = project();
    writeFileSync(p.at("src/deep/app.ts"), "other\n");
    expect((await p.run(["Read", { file_path: "app.ts" }]))[0]).toMatch(/does not exist\. Did you mean src\/(deep\/)?app\.ts, src\/(deep\/)?app\.ts\?$/);
    expect((await p.run(["Read", { file_path: "src/application.tsx" }]))[0]).not.toContain("export");
    expect((await p.run(["Read", { file_path: "src/app.js" }]))[0]).toContain("Did you mean src/");
    expect((await p.run(["Read", { file_path: "/etc/nowhere/app.ts" }]))[0]).toContain("does not exist");
    p.r.cleanup();
  });

  test("is settled before the person is asked, so what is allowed is what is changed; a new file goes where it was named", async () => {
    const p = project();
    await p.run(["Read", { file_path: "app.ts" }]);
    let asked = "";
    const r = p.r;
    const turn = p.run(["Write", { file_path: ` "${p.at("src/new file.ts")}" `, content: "x\n" }]);
    await turn;
    expect(p.text("src/new file.ts")).toBe("x\n");
    asked = JSON.stringify(r.events.filter((e) => e.ev === "tool" && e.name === "Write").at(-1));
    expect(asked).not.toContain('\\" ');
    r.cleanup();
  });
});

describe("an edit that does not fit", () => {
  test("shows the nearest lines as they are in the file, and the next edit made from them works", async () => {
    const p = project();
    const [, miss, done] = await p.run(["Read", { file_path: "src/app.ts" }], ["Edit", { file_path: "src/app.ts", old_string: "  const ok = check(user, password);\n  if (!ok) return false;", new_string: "x" }], ["Edit", { file_path: "src/app.ts", old_string: "  const ok = check(user, pass);\n  if (!ok) return false;", new_string: "  if (!check(user, pass)) return false;" }]);
    expect(miss).toContain("The nearest text in the file is:\n     2\t  const ok = check(user, pass);\n     3\t  if (!ok) return false;");
    expect(done).toContain("Edited");
    p.r.cleanup();
  });

  test("because it is already made says so; one like nothing in the file asks for a read", async () => {
    const p = project();
    const out = await p.run(["Read", { file_path: "src/app.ts" }], ["Edit", { file_path: "src/app.ts", old_string: "  let fine = verify(who);\n", new_string: "  const ok = check(user, pass);\n" }], ["Edit", { file_path: "src/app.ts", old_string: "SELECT * FROM users", new_string: "x" }], ["Read", { file_path: "src/app.ts" }]);
    expect(out[1]).toContain("new_string is already in the file (line 2): if this change was made before");
    expect(out[2]).toContain("Read the file again");
    expect(out[3]).toContain("export function login");
    p.r.cleanup();
  });

  test("with its line ends written out as \\n is read as it was meant, unless the file really has them so", async () => {
    const p = project();
    writeFileSync(p.at("a.py"), "def f():\n\treturn 1\n");
    writeFileSync(p.at("b.js"), 'const s = "one\\ntwo";\n');
    await p.run(["Read", { file_path: "a.py" }], ["Edit", { file_path: "a.py", old_string: "def f():\\n\\treturn 1", new_string: "def g():\\n\\treturn 2" }], ["Read", { file_path: "b.js" }], ["Edit", { file_path: "b.js", old_string: "one\\ntwo", new_string: "three\\nfour" }]);
    expect(p.text("a.py")).toBe("def g():\n\treturn 2\n");
    expect(p.text("b.js")).toBe('const s = "three\\nfour";\n');
    p.r.cleanup();
  });
});

describe("a change that breaks the file", () => {
  test("is told with its line, for code and for settings; a file that was broken before, and a good change, are not", async () => {
    const p = project();
    writeFileSync(p.at("bad.ts"), "const = 1;\nlet a = 1;\n");
    writeFileSync(p.at("c.json"), '{\n  // a note\n  "a": 1\n}\n');
    writeFileSync(p.at("d.yaml"), "a: 1\n");
    const out = await p.run(
      ["Read", { file_path: "src/app.ts" }], ["Edit", { file_path: "src/app.ts", old_string: "  return true;\n}", new_string: "  return true;" }], ["Edit", { file_path: "src/app.ts", old_string: "  return true;", new_string: "  return true;\n}" }],
      ["Read", { file_path: "bad.ts" }], ["Edit", { file_path: "bad.ts", old_string: "let a = 1;", new_string: "let a = 2;" }],
      ["Read", { file_path: "c.json" }], ["Edit", { file_path: "c.json", old_string: '"a": 1', new_string: '"a": 1 "b": 2' }],
      ["Write", { file_path: "new.tsx", content: "export const A = () => <div>;\n" }], ["Write", { file_path: "e.toml", content: "a = \n" }],
      ["Read", { file_path: "d.yaml" }], ["Edit", { file_path: "d.yaml", old_string: "a: 1", new_string: "a: [1" }]);
    const warned = out.map((o) => /Warning: (\S+) can no longer be read/.exec(o)?.[1]);
    expect(warned).toEqual([undefined, "app.ts", undefined, undefined, undefined, undefined, "c.json", "new.tsx", "e.toml", undefined, "d.yaml"]);
    expect(out[1]).toMatch(/line \d+: /);
    p.r.cleanup();
  });
});

describe("a search that finds nothing as it was written", () => {
  test("is made as plain text, then ignoring case, and says so; what is found as written says nothing", async () => {
    const p = project();
    const [plain, broken, upper, exact, none] = await p.run(["Grep", { pattern: "check(user, pass)" }], ["Grep", { pattern: "login(" }], ["Grep", { pattern: "LOGIN" }], ["Grep", { pattern: "log.n" }], ["Grep", { pattern: "nowhere(" }]);
    expect(plain).toContain("src/app.ts:2:");
    expect(plain).toContain("searched as plain text");
    expect(broken).toContain("src/app.ts:1:");
    expect(upper).toContain("differ in upper and lower case");
    expect(exact).toBe("src/app.ts:1:export function login(user: string, pass: string) {");
    expect(none).toMatch(/^(No matches|Error: )/);
    const kept = process.env.PATH;
    process.env.PATH = "";
    try {
      const [slow, slowBroken, slowUpper] = await p.run(["Grep", { pattern: "check(user, pass)" }], ["Grep", { pattern: "login(" }], ["Grep", { pattern: "LOGIN" }]);
      for (const out of [slow, slowBroken, slowUpper]) expect(out).toContain("src/app.ts:");
    } finally { process.env.PATH = kept; }
    p.r.cleanup();
  });

  test("Glob: a full path, a folder, a bare name and a pattern without its folder find what they mean", async () => {
    const p = project();
    for (const pattern of [p.at("src/**/*.ts"), "src", "src/", "app.ts", "app", "*.ts", "/src/*.ts"]) expect([pattern, (await p.run(["Glob", { pattern }]))[0]]).toEqual([pattern, expect.stringMatching(/^src\/app\.ts/)]);
    expect((await p.run(["Glob", { pattern: "**/*.ts" }]))[0]).toBe("src/app.ts");
    expect((await p.run(["Glob", { pattern: "*.rs" }]))[0]).toBe("No files matched.");
    p.r.cleanup();
  });
});

test("UTF-16 text without its mark is read and changed, and stays as it was stored; a binary file is still refused", async () => {
  const p = project();
  writeFileSync(p.at("w.txt"), Buffer.from("hello world\r\nsecond line\r\n", "utf16le"));
  writeFileSync(p.at("b.bin"), Buffer.from([1, 0, 2, 0, 0, 0, 255, 0, 3, 7, 0, 0]));
  const out = await p.run(["Read", { file_path: "w.txt" }], ["Edit", { file_path: "w.txt", old_string: "world", new_string: "there" }], ["Read", { file_path: "b.bin" }]);
  expect(out[0]).toContain("     2\tsecond line");
  expect(readFileSync(p.at("w.txt"))).toEqual(Buffer.from("hello there\r\nsecond line\r\n", "utf16le"));
  expect(out[2]).toContain("looks binary");
  p.r.cleanup();
});
