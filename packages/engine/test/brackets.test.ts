import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canScan, leftOpen } from "../src/code/brackets.ts";
import { brokenForItsLanguage } from "../src/code/own-tools.ts";
import { listFiles, privateBelow } from "../src/tools/file-list.ts";

const dir = mkdtempSync(join(tmpdir(), "nv-brackets-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("a bracket an edit left open, in a language whose own tool is not here", () => {
  const JAVA = 'class A {\n  // a } in a comment\n  char c = \'{\'; String s = "}\\"{"; /* ( */\n  void f() { g(1, h[2]); }\n}\n';

  test("whole code is whole, whatever stands in its texts and comments", () => {
    expect(leftOpen("A.java", JAVA)).toBeUndefined();
    expect(leftOpen("a.rs", "fn f<'a>(x: &'a str) -> char { /* a /* b */ { */ '\\u{7b}' }\nconst T: &str = \"over\n{ lines\";")).toBeUndefined();
    expect(leftOpen("a.go", "var s = `{\n(`\nfunc f() rune { return '\\'' }")).toBeUndefined();
  });

  test("what is open is named with its line", () => {
    expect(leftOpen("A.java", JAVA.replace("h[2]);", "h[2];"))).toEqual({ line: 4, what: "a } stands where the ( of line 4 should be closed" });
    expect(leftOpen("A.java", JAVA.trimEnd().slice(0, -1))).toEqual({ line: 1, what: "the { is never closed" });
    expect(leftOpen("A.java", `${JAVA}}`)).toEqual({ line: 6, what: "a } closes nothing" });
  });

  test("it is silent where it cannot be sure, and where it was open before", async () => {
    expect(canScan("a.c", "#ifdef X\nif (a) {\n#else\nif (b) {\n#endif\n}")).toBe(false);
    expect(canScan("a.kt", 'val s = "${f("}")}"')).toBe(false);
    expect(canScan("a.txt", "{")).toBe(false);
    expect(await brokenForItsLanguage("A.java", JAVA, `${JAVA}}`)).toContain("A.java is broken at line 6: a } closes nothing. It was not before this change.");
    expect(await brokenForItsLanguage("A.java", `${JAVA}}`, `${JAVA}}}`)).toBe("");
  });
});

describe("what a listing leaves out", () => {
  test("the folders macOS asks the person about, only when the search starts above them", () => {
    expect(privateBelow("/Users/sam", "darwin", "/Users/sam")).toContain("Documents");
    expect(privateBelow("/Users", "darwin", "/Users/sam")).toContain("sam/Library");
    expect(privateBelow("/Users/sam/Documents/app", "darwin", "/Users/sam")).toEqual([]);
    expect(privateBelow("/Users/sam", "linux", "/Users/sam")).toEqual([]);
  });

  test.if(process.platform !== "win32" && process.getuid?.() !== 0)("a folder that may not be read does not end the list", async () => {
    for (const name of ["a", "b", "c"]) { mkdirSync(join(dir, name)); writeFileSync(join(dir, name, "x.txt"), "x"); }
    chmodSync(join(dir, "b"), 0);
    const path = process.env.PATH;
    try { process.env.PATH = ""; expect((await listFiles(dir, { hidden: false, signal: new AbortController().signal })).files.sort()).toEqual(["a/x.txt", "c/x.txt"]); }
    finally { process.env.PATH = path; chmodSync(join(dir, "b"), 0o755); }
  });
});
