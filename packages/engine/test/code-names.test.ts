import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeSense } from "../src/code/index.ts";
import { definedIn } from "../src/code/names.ts";
import { Sandbox } from "../src/sandbox/index.ts";

const dirs: string[] = [], open: CodeSense[] = [];
afterAll(() => { for (const c of open) c.close(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const fresh = (): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), "navvied-names-"))); dirs.push(d); return d; };
const sense = (cwd: string): CodeSense => { const c = new CodeSense({ cwd, sandbox: new Sandbox({ setting: () => ({ on: false, network: true }) }), trusted: () => false, waitMs: 30_000 }); open.push(c); return c; };

const LANGUAGES: readonly [ext: string, defines: string, uses: string][] = [
  ["js", "export function loginUser(a) {\n  return a;\n}\n", 'import { loginUser } from "./auth.js";\nloginUser(1);\n'],
  ["py", "def loginUser(a):\n    return a\n", "from auth import loginUser\nloginUser(1)\n"],
  ["go", "package m\n\nfunc loginUser(a int) int {\n\treturn a\n}\n", "package m\n\nvar x = loginUser(1)\n"],
  ["rs", "pub fn loginUser(a: i32) -> i32 {\n    a\n}\n", "mod auth;\nfn main() { auth::loginUser(1); }\n"],
  ["java", "class Auth {\n  public static int loginUser(int a) {\n    return a;\n  }\n}\n", "class Page {\n  int x = Auth.loginUser(1);\n}\n"],
  ["kt", "fun loginUser(a: Int): Int {\n  return a\n}\n", "val x = loginUser(1)\n"],
  ["c", "int loginUser(int a) {\n  return a;\n}\n", '#include "auth.h"\nint main() { return loginUser(1); }\n'],
  ["cpp", "std::string *Auth::loginUser(const int &a) {\n  return nullptr;\n}\n", '#include "auth.h"\nint main() { Auth().loginUser(1); }\n'],
  ["cs", "class Auth {\n  public async Task<int> loginUser(int a) {\n    return a;\n  }\n}\n", "class Page {\n  int x = auth.loginUser(1);\n}\n"],
  ["php", "<?php\nfunction loginUser($a) {\n  return $a;\n}\n", '<?php\nrequire "auth.php";\nloginUser(1);\n'],
  ["rb", "def loginUser(a)\n  a\nend\n", 'require "auth"\nloginUser(1)\n'],
  ["swift", "func loginUser(_ a: Int) -> Int {\n  return a\n}\n", "let x = loginUser(1)\n"],
  ["dart", "int loginUser(int a) {\n  return a;\n}\n", "import 'auth.dart';\nvar x = loginUser(1);\n"],
  ["lua", "function loginUser(a)\n  return a\nend\n", 'require("auth")\nloginUser(1)\n'],
  ["sh", "loginUser() {\n  echo hi\n}\n", ". ./auth.sh\nloginUser 1\n"],
  ["ex", "defmodule Auth do\n  def loginUser(a) do\n    a\n  end\nend\n", "auth = 1\nAuth.loginUser(1)\n"],
  ["scala", "def loginUser(a: Int): Int = {\n  a\n}\n", "val x = loginUser(1)\n"],
  ["zig", "pub fn loginUser(a: i32) i32 {\n    return a;\n}\n", 'const auth = @import("auth.zig");\nconst x = auth.loginUser(1);\n'],
  ["sql", "CREATE TABLE IF NOT EXISTS loginUser (\n  id int\n);\n", "SELECT * FROM loginUser;\n"],
  ["sol", "contract Auth {\n  function loginUser(uint a) public {\n  }\n}\n", "contract Page {\n  uint x = auth.loginUser(1);\n}\n"],
  ["jl", "function loginUser(a)\n  a\nend\n", 'include("auth.jl")\nloginUser(1)\n'],
  ["ps1", "function loginUser {\n  1\n}\n", ". ./auth.ps1\nloginUser 1\n"],
];

describe("a name that is taken away while other files still use it", () => {
  test.each(LANGUAGES)("is told in .%s, with nothing installed", async (ext, defines, uses) => {
    const d = fresh(), file = join(d, `auth.${ext}`), kept = process.env.PATH;
    writeFileSync(file, defines);
    writeFileSync(join(d, `page.${ext}`), uses);
    writeFileSync(join(d, "notes.md"), "loginUser is described here, see auth\n");
    process.env.PATH = "/nowhere";
    try {
      const code = sense(d), renamed = defines.replaceAll("loginUser", "signInUser");
      const said = await code.changed(file, defines, renamed);
      expect(said).toMatch(new RegExp(`took a name out of auth\\.${ext} that is still used:\\n(?:.*\\n)*page\\.${ext}:\\d+: loginUser: `));
      expect(said).not.toContain("notes.md");
      expect(await code.changed(file, defines, `${defines}\n`)).toBe("");
      const [found] = await code.find("loginUser");
      expect(code.shown(found!)).toMatch(new RegExp(`^auth\\.${ext}:\\d+$`));
      expect((await code.usesOf([found!]))[0]!.some((u) => u.file.endsWith(`page.${ext}`))).toBe(true);
    } finally { process.env.PATH = kept; }
  });

  test("that other files define too is told only where the file is named with it", async () => {
    const d = fresh(), file = join(d, "auth.py"), was = "def register(a):\n    return a\n";
    writeFileSync(file, was);
    writeFileSync(join(d, "tools.py"), "def register(b):\n    return b\n");
    writeFileSync(join(d, "one.py"), "import auth\nauth.register(1)\n");
    writeFileSync(join(d, "two.py"), 'import auth\nregister = 3\nprint(register)\n');
    writeFileSync(join(d, "three.py"), 'import auth\nfrom tools import register\nregister(1)\n"""\nregister is said here\n"""\n');
    const said = await sense(d).changed(file, was, "def enrol(a):\n    return a\n");
    expect(said).toContain("one.py:2: register: auth.register(1)");
    expect(said).not.toContain("two.py");
    expect(said).not.toContain("three.py");
  });

  test("is not told for another thing of the same name, for a file that has nothing to do with it, or when it only moved within the file", async () => {
    const d = fresh(), file = join(d, "auth.py"), was = "def loginUser(a):\n    return a\n";
    writeFileSync(file, was);
    writeFileSync(join(d, "own.py"), "import auth\ndef loginUser(b):\n    return b\nloginUser(2)\n");
    writeFileSync(join(d, "other.py"), "from billing import loginUser\nloginUser(1)\n");
    writeFileSync(join(d, "talk.py"), "import auth\n# loginUser was here\nprint(\"press loginUser to go on\", 'loginUser')\n");
    const code = sense(d);
    expect(await code.changed(file, was, "def signInUser(a):\n    return a\n")).toBe("");
    expect(await code.changed(file, was, `import os\n\n\n${was}`)).toBe("");
  });
});

test("what is no definition is not taken for one", () => {
  const names = (file: string, text: string): string[] => definedIn(file, text).map((p) => p.name);
  expect(names("a.c", "  return compute(x);\n  if (ready(x)) {\n  value = compute(x);\n// int old(int a) {\nelse run(x);\n")).toEqual([]);
  expect(names("a.js", "  const inner = 1;\n  let x = make();\n// function old() {}\n")).toEqual([]);
  expect(names("a.py", "if a == b:\n    total = 1\nx == 3\n")).toEqual([]);
  expect(names("a.py", "LIMIT = 3\nclass Box:\n    def grow(self):\n        pass\n")).toEqual(["LIMIT", "Box", "grow"]);
});

test("a line made to be slow to read is not", () => {
  const from = performance.now();
  for (const line of [`${"a ".repeat(240)}!`, `${"a::".repeat(160)}`, `${"a<b ".repeat(120)}(`, `${"* & ".repeat(120)}x`]) for (const ext of ["c", "cs", "java"]) definedIn(`a.${ext}`, `${line}\n`.repeat(20));
  expect(performance.now() - from).toBeLessThan(500);
});

test.skipIf(!Bun.which("python3") || !Bun.which("bash"))("a change that breaks a file is told by the language's own tools when they are there, and only when this change broke it", async () => {
  const d = fresh(), code = sense(d), py = join(d, "a.py"), sh = join(d, "a.sh");
  expect(await code.changed(py, "x = 1\n", "x = 1\ndef f(:\n")).toMatch(/Warning: a\.py is broken at line 2: .+\. It was not before this change\. Fix it now\.$/);
  expect(await code.changed(py, "def f(:\n", "def f(:\n\n")).toBe("");
  expect(await code.changed(sh, "echo hi\n", "if true; then\necho hi\n")).toContain("a.sh is broken at line");
});

test.skipIf(process.platform === "win32")("a language's own tool that gives no answer is not taken for a good file: the check that is built in judges it", async () => {
  const d = fresh(), before = process.env.PATH;
  writeFileSync(join(d, "python3"), "#!/bin/sh\nkill -9 $$\n", { mode: 0o755 });
  process.env.PATH = `${d}:${before}`;
  try {
    expect(await sense(d).changed(join(d, "a.py"), "x = 1\n", "x = 1\ndef f(:\n")).toContain("a.py is broken at line 2");
    expect(await sense(d).changed(join(d, "a.py"), "x = 1\n", "x = 2\n")).toBe("");
  } finally { process.env.PATH = before; }
});
