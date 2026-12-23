import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IMPORT_DEPTH, INSTRUCTION_FILE, LOCAL_INSTRUCTION_FILE, instructionFiles, loadInstructions } from "../src/index.ts";
import { systemPrompt } from "../src/prompt.ts";
import { INIT_REQUEST } from "../src/init-request.ts";
import { cleanupAll, prompt, rig } from "./helpers.ts";
import { stopAllJobs } from "../src/index.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const tmp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "navvied-instr-"))); dirs.push(d); return d; };
afterAll(hook("instructions removes what it made", async () => { await stopAllJobs(); await cleanupAll(); await removeTrees(dirs); }), HOOK_MS);
const put = (dir: string, text: string) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, INSTRUCTION_FILE), text); };

describe("loadInstructions", () => {
  test("nothing there → undefined", () => expect(loadInstructions(tmp())).toBeUndefined());

  test("reads the file in the working directory", () => {
    const d = tmp(); put(d, "Use tabs.\n");
    expect(loadInstructions(d)).toBe(`# Instructions from ${INSTRUCTION_FILE}\nUse tabs.`);
  });

  test("walks up to the project root (the directory with .git), outer files first so inner ones win", () => {
    const root = tmp();
    mkdirSync(join(root, ".git"));
    put(root, "root rule");
    put(join(root, "packages/app"), "app rule");
    const out = loadInstructions(join(root, "packages/app"))!;
    expect(out.indexOf("root rule")).toBeLessThan(out.indexOf("app rule"));
    expect(out).toContain("# Instructions from ../../NAVVIED.md");
  });

  test("does not read above the project root", () => {
    const outer = tmp(), project = join(outer, "project");
    put(outer, "outside the project");
    mkdirSync(join(project, ".git"), { recursive: true });
    put(project, "inside");
    expect(loadInstructions(project)).not.toContain("outside the project");
  });

  test("the user's own file comes first", () => {
    const d = tmp(), user = tmp();
    mkdirSync(join(d, ".git")); put(d, "project rule"); put(user, "personal rule");
    const out = loadInstructions(d, user)!;
    expect(out.startsWith("# Your personal instructions\npersonal rule")).toBe(true);
    expect(out).toContain("project rule");
  });

  test("blank files and directories with that name are ignored", () => {
    const d = tmp(); mkdirSync(join(d, ".git"));
    writeFileSync(join(d, INSTRUCTION_FILE), "  \n");
    expect(loadInstructions(d)).toBeUndefined();
    rmSync(join(d, INSTRUCTION_FILE)); mkdirSync(join(d, INSTRUCTION_FILE));
    expect(loadInstructions(d)).toBeUndefined();
  });

  test("every file is read whole, however long, and nothing is cut from the total", () => {
    const d = tmp(); mkdirSync(join(d, ".git"));
    const nested = join(d, "1/2/3/4");
    for (const p of ["", "1", "1/2", "1/2/3", "1/2/3/4"]) put(join(d, p), `${p || "top"} ${"z".repeat(50_000)} end`);
    const all = loadInstructions(nested)!;
    for (const p of ["top", "1", "1/2", "1/2/3", "1/2/3/4"]) expect(all).toContain(`${p} ${"z".repeat(50_000)} end`);
    expect(all).not.toContain("truncated");
  });
});

describe("in the prompt", () => {
  const info = { cwd: "/w", platform: "linux", date: "2026-01-01" };
  test("included when present, absent otherwise", () => {
    expect(systemPrompt({ ...info, instructions: "Always run the linter." }, "auto")).toContain("Always run the linter.");
    expect(systemPrompt(info, "auto")).not.toContain("standing instructions");
  });
});

describe("in the engine", () => {
  test("re-read at every model call, so an edit applies to the next turn", async () => {
    let text = "first rule";
    const r = rig(() => ({ text: "ok" }), { instructions: () => text });
    await r.turn(prompt("one"));
    text = "second rule";
    await r.turn(prompt("two"));
    expect(r.provider.requests[0]!.system).toContain("first rule");
    expect(r.provider.requests[1]!.system).toContain("second rule");
    expect(r.provider.requests[1]!.system).not.toContain("first rule");
    r.cleanup();
  });

  test("the instructions are asked for with whether the model is a small one, so its notes get the smaller share", async () => {
    const seen: boolean[] = [];
    for (const small of [true, false]) {
      const r = rig(() => ({ text: "ok" }), { small, instructions: (request) => { seen.push(request?.small ?? false); return undefined; } });
      await r.turn(prompt("hello"));
      r.cleanup();
    }
    expect(seen).toEqual([true, false]);
  });

  test("a folder's instructions reach the next step once the agent read a file in it", async () => {
    const seen: (readonly string[])[] = [];
    const r = rig((_req, n, dir) => {
      if (n === 0) { mkdirSync(join(dir, "api"), { recursive: true }); writeFileSync(join(dir, "api", "server.ts"), "x"); return { calls: [{ name: "Read", args: { file_path: join(dir, "api", "server.ts") }, id: "t1" }] }; }
      return { text: "done" };
    }, { instructions: (request) => { seen.push(request?.touched ?? []); return undefined; } });
    await r.turn(prompt("look at the api"));
    expect(seen[0]).toEqual([]);
    expect(seen[1]!.some((p) => p.endsWith(join("api", "server.ts")))).toBe(true);
    r.cleanup();
  });
});

describe("/init", () => {
  test("an agent engine offers it, and it starts a turn that asks for NAVVIED.md", async () => {
    const r = rig(() => ({ text: "written" }));
    await r.turn({ cmd: "init" });
    expect(r.of("caps").at(-1)!.init).toBe(true);
    const asked = r.provider.requests[0]!.messages.at(-1)!;
    expect(JSON.stringify(asked.content)).toContain(JSON.stringify(INIT_REQUEST).slice(1, -1));
    r.cleanup();
  });
});

describe("every agent's instruction files, under one name", () => {
  const names = ["NAVVIED.md", "AGENTS.md", "OTHER.md"];
  const write = (dir: string, name: string, text: string) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), text); };

  test("by default only NAVVIED.md is read", () => {
    const d = tmp(); write(d, "AGENTS.md", "from agents");
    expect(loadInstructions(d)).toBeUndefined();
  });
  test("every name in a folder is read and merged, NAVVIED.md first, and only NAVVIED.md is named", () => {
    const d = tmp(); write(d, "AGENTS.md", "from agents"); write(d, "OTHER.md", "from other"); write(d, "NAVVIED.md", "from navvied");
    const out = loadInstructions(d, undefined, undefined, names)!;
    expect(out).toBe("# Instructions from NAVVIED.md\nfrom navvied\n\nfrom agents\n\nfrom other");
    expect(instructionFiles(d, undefined, names)).toEqual(["NAVVIED.md"]);
  });
  test("a folder with only another agent's file is named NAVVIED.md all the same", () => {
    const root = tmp(); mkdirSync(join(root, ".git"));
    write(root, "AGENTS.md", "root rule"); write(join(root, "app"), "OTHER.md", "app rule");
    const out = loadInstructions(join(root, "app"), undefined, undefined, names)!;
    expect(out.indexOf("root rule")).toBeLessThan(out.indexOf("app rule"));
    expect(out).toContain("# Instructions from ../NAVVIED.md");
    expect(out).not.toContain("AGENTS.md");
    expect(instructionFiles(join(root, "app"), undefined, names)).toEqual(["../NAVVIED.md", "NAVVIED.md"]);
  });
  test("the same text kept under two names is read once", () => {
    const d = tmp(); write(d, "NAVVIED.md", "one rule"); write(d, "AGENTS.md", "one rule\n");
    expect(loadInstructions(d, undefined, undefined, names)).toBe("# Instructions from NAVVIED.md\none rule");
  });
  test("an empty file adds nothing", () => {
    const d = tmp(); write(d, "NAVVIED.md", "  \n"); write(d, "AGENTS.md", "real text");
    expect(loadInstructions(d, undefined, undefined, names)).toBe("# Instructions from NAVVIED.md\nreal text");
  });
  test("the user's own folder only ever offers NAVVIED.md", () => {
    const home = tmp(), project = tmp();
    write(home, "AGENTS.md", "personal agents");
    expect(loadInstructions(project, home, undefined, names)).toBeUndefined();
  });
});

describe("the local file", () => {
  test("NAVVIED.local.md is read after the folder's own files, and named", () => {
    const d = tmp(); put(d, "shared rule"); writeFileSync(join(d, LOCAL_INSTRUCTION_FILE), "my own rule");
    expect(loadInstructions(d)).toBe("# Instructions from NAVVIED.md\nshared rule\n\n# Instructions from NAVVIED.local.md\nmy own rule");
    expect(instructionFiles(d)).toEqual(["NAVVIED.md", "NAVVIED.local.md"]);
  });
});

describe("imports", () => {
  test("@path includes another file, relative to the file that names it", () => {
    const d = tmp(); mkdirSync(join(d, "docs")); writeFileSync(join(d, "docs", "style.md"), "use tabs");
    put(d, "follow the style\n@docs/style.md");
    expect(loadInstructions(d)).toBe("# Instructions from NAVVIED.md\nfollow the style\nuse tabs");
  });
  test("a file that includes itself, or two that include each other, are read once each", () => {
    const d = tmp(); writeFileSync(join(d, "a.md"), "from a\n@b.md"); writeFileSync(join(d, "b.md"), "from b\n@a.md");
    put(d, "@a.md\n@NAVVIED.md");
    const out = loadInstructions(d)!;
    expect(out.match(/from a/g)).toHaveLength(1);
    expect(out.match(/from b/g)).toHaveLength(1);
  });
  test("includes stop at the deepest level allowed", () => {
    const d = tmp();
    for (let i = 0; i <= IMPORT_DEPTH + 1; i++) writeFileSync(join(d, `f${i}.md`), `level ${i}\n@f${i + 1}.md`);
    put(d, "@f0.md");
    const out = loadInstructions(d)!;
    expect(out).toContain(`level ${IMPORT_DEPTH - 1}`);
    expect(out).not.toContain(`level ${IMPORT_DEPTH}`);
  });
  test("an address that is no file, or an email, is left as it is", () => {
    const d = tmp(); put(d, "write to me@example.com\n@missing.md");
    expect(loadInstructions(d)).toBe("# Instructions from NAVVIED.md\nwrite to me@example.com\n@missing.md");
  });
});

describe("folders and paths the agent touches", () => {
  test("a subfolder's instructions apply once a file in it was touched, never before", () => {
    const root = tmp(); mkdirSync(join(root, ".git")); put(root, "root rule"); put(join(root, "api", "v2"), "api rule");
    expect(loadInstructions(root)).not.toContain("api rule");
    const out = loadInstructions(root, undefined, undefined, undefined, [join(root, "api", "v2", "server.ts")])!;
    expect(out).toContain("# Instructions from api/v2/NAVVIED.md\napi rule");
    expect(instructionFiles(root, undefined, undefined, [join(root, "api", "v2", "server.ts")])).toEqual(["NAVVIED.md", "api/v2/NAVVIED.md"]);
  });
  test("a file outside the project brings nothing", () => {
    const root = tmp(), other = tmp(); mkdirSync(join(root, ".git")); put(other, "elsewhere");
    expect(loadInstructions(root, undefined, undefined, undefined, [join(other, "x.ts")])).toBeUndefined();
  });
  test("a rule with paths applies once a matching file was touched; a rule without paths always", () => {
    const root = tmp(); mkdirSync(join(root, ".git")); mkdirSync(join(root, ".navvied", "rules"), { recursive: true });
    writeFileSync(join(root, ".navvied", "rules", "tests.md"), "---\npaths:\n  - \"**/*.test.ts\"\n---\nwrite the test first");
    writeFileSync(join(root, ".navvied", "rules", "always.md"), "be brief");
    expect(loadInstructions(root)).toBe("# Instructions from .navvied/rules/always.md\nbe brief");
    const out = loadInstructions(root, undefined, undefined, undefined, [join(root, "src", "a.test.ts")])!;
    expect(out).toContain("# Instructions from .navvied/rules/tests.md\nwrite the test first");
    expect(out).not.toContain("paths:");
  });
});
