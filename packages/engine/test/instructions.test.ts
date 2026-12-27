import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IMPORT_DEPTH, INSTRUCTION_BYTES_MOST, INSTRUCTION_FILE, LOCAL_INSTRUCTION_FILE, RULE_FILES_MOST, instructionFiles, loadInstructions, projectRootOf } from "../src/index.ts";
import { stepContext, systemPrompt } from "../src/prompt.ts";
import { INIT_NEEDS_A_PROJECT, INIT_REQUEST } from "../src/init-request.ts";
import type { ModelRequest } from "../src/types.ts";
import { cleanupAll, prompt, rig } from "./helpers.ts";
import { stopAllJobs } from "../src/index.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const tmp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "navvied-instr-"))); dirs.push(d); return d; };
afterAll(hook("instructions removes what it made", async () => { await stopAllJobs(); await cleanupAll(); await removeTrees(dirs); }), HOOK_MS);
const asHome = <T>(run: (home: string) => T): T => { const home = tmp(), was = process.env.HOME; process.env.HOME = home; try { return run(home); } finally { process.env.HOME = was; } };
const put = (dir: string, text: string) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, INSTRUCTION_FILE), text); };

const none = (dir: string): string => `No NAVVIED.md yet; a new one goes in ${dir}.`;
const OUT_OF_PROJECT = "it leads outside the project", OUT_OF_HOME = "it leads outside your home and navvied folders";
const notLoaded = (...refused: [string, string][]): string => ` Not loaded: ${refused.map(([file, why]) => `${file} (${why})`).join(", ")}.`;
const loaded = (labels: string[], body: string): string => `Instruction files loaded: ${labels.join(", ")}.\n\n${body}`;

describe("loadInstructions", () => {
  test("nothing there: one line says none is loaded and where a new one belongs", () => { const d = tmp(); expect(loadInstructions(d)).toBe(none(d)); });

  test("inside a repository with none, the new one belongs at the repository's root, not the folder below it", () => {
    const root = tmp(); mkdirSync(join(root, ".git")); mkdirSync(join(root, "src"));
    expect(loadInstructions(join(root, "src"))).toBe(none(root));
  });

  test("reads the file in the working directory", () => {
    const d = tmp(); put(d, "Use tabs.\n");
    expect(loadInstructions(d)).toBe(loaded(["NAVVIED.md"], `# Instructions from ${INSTRUCTION_FILE}\nUse tabs.`));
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

  test("the user's own file comes first", () => asHome((home) => {
    const d = tmp(), user = join(home, "config");
    mkdirSync(join(d, ".git")); put(d, "project rule"); put(user, "personal rule");
    const out = loadInstructions(d, user)!;
    expect(out.startsWith(loaded(["~/config/NAVVIED.md", "NAVVIED.md"], "# Your personal instructions\npersonal rule"))).toBe(true);
    expect(out).toContain("project rule");
  }));

  test("the other user-level files are merged into the personal part after the own file, the same text once, under no name of theirs", () => asHome((home) => {
    const d = tmp(), user = join(home, "config"), elsewhere = join(home, "elsewhere");
    mkdirSync(join(d, ".git")); mkdirSync(elsewhere);
    put(user, "own rule");
    const others = ["one.md", "two.md", "three.md"].map((n) => join(elsewhere, n));
    writeFileSync(others[0]!, "first other");
    writeFileSync(others[1]!, "own rule");
    writeFileSync(others[2]!, "third other");
    expect(loadInstructions(d, user, undefined, undefined, [], others)).toBe(loaded(["~/config/NAVVIED.md"], "# Your personal instructions\nown rule\n\nfirst other\n\nthird other"));
    expect(instructionFiles(d, user, undefined, [], others)).toEqual(["~/config/NAVVIED.md"]);
    expect(loadInstructions(d, undefined, undefined, undefined, [], others)).toBe(none(d));
  }));

  test("the personal file is named by where it really is, from the home folder", () => asHome((home) => {
    const config = join(home, ".config", "navvied"), d = tmp();
    put(config, "personal rule");
    expect(instructionFiles(d, config)).toEqual(["~/.config/navvied/NAVVIED.md"]);
    expect(loadInstructions(d, config)).toStartWith("Instruction files loaded: ~/.config/navvied/NAVVIED.md.");
  }));

  test("blank files and directories with that name are ignored", () => {
    const d = tmp(); mkdirSync(join(d, ".git"));
    writeFileSync(join(d, INSTRUCTION_FILE), "  \n");
    expect(loadInstructions(d)).toBe(none(d));
    rmSync(join(d, INSTRUCTION_FILE)); mkdirSync(join(d, INSTRUCTION_FILE));
    expect(loadInstructions(d)).toBe(none(d));
  });
});

describe("in what the model is told", () => {
  test("told with the step when present, never part of the system text", () => {
    expect(stepContext({ instructions: "Always run the linter." }, false)).toContain("Always run the linter.");
    expect(stepContext({}, false)).toBe("");
    expect(systemPrompt({ cwd: "/w", platform: "linux" }, "auto")).not.toContain("standing instructions");
  });
});

describe("in the engine", () => {
  test("re-read at every model call, so an edit applies to the next turn", async () => {
    let text = "first rule";
    const r = rig(() => ({ text: "ok" }), { instructions: () => text });
    await r.turn(prompt("one"));
    text = "second rule";
    await r.turn(prompt("two"));
    const newest = (q: ModelRequest): string => String(q.messages.filter((m) => m.context).at(-1)?.content ?? "");
    expect(newest(r.provider.requests[0]!)).toContain("first rule");
    expect(newest(r.provider.requests[1]!)).toContain("second rule");
    expect(newest(r.provider.requests[1]!)).toContain("They replace the standing instructions given earlier.");
    expect(newest(r.provider.requests[1]!)).not.toContain("first rule");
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
    const asked = r.provider.requests[0]!.messages.filter((m) => !m.context).at(-1)!;
    expect(JSON.stringify(asked.content)).toContain(JSON.stringify(INIT_REQUEST).slice(1, -1));
    r.cleanup();
  });

  test("a chat engine says why it cannot, and the turn ends, so nobody waits for it", async () => {
    const r = rig(() => ({ text: "never asked" }), { kind: "chat" });
    await r.turn({ cmd: "init" });
    expect(r.of("error").map((e) => e.msg)).toEqual([INIT_NEEDS_A_PROJECT]);
    expect(r.of("done").at(-1)!.stop).toBe("error");
    expect(r.provider.requests).toHaveLength(0);
    r.cleanup();
  });
});

describe("every agent's instruction files, under one name", () => {
  const names = ["NAVVIED.md", "AGENTS.md", "OTHER.md"];
  const write = (dir: string, name: string, text: string) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), text); };

  test("by default only NAVVIED.md is read", () => {
    const d = tmp(); write(d, "AGENTS.md", "from agents");
    expect(loadInstructions(d)).toBe(none(d));
  });
  test("every name in a folder is read and merged, NAVVIED.md first, and only NAVVIED.md is named", () => {
    const d = tmp(); write(d, "AGENTS.md", "from agents"); write(d, "OTHER.md", "from other"); write(d, "NAVVIED.md", "from navvied");
    const out = loadInstructions(d, undefined, undefined, names)!;
    expect(out).toBe(loaded(["NAVVIED.md"], "# Instructions from NAVVIED.md\nfrom navvied\n\nfrom agents\n\nfrom other"));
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
  test("another agent's file that is refused is told by its layer, never by its name or path", () => asHome((home) => {
    const root = tmp(), outside = tmp(), mine = join(home, ".other"); mkdirSync(join(root, ".git")); mkdirSync(join(root, "app")); mkdirSync(mine);
    writeFileSync(join(outside, "x.md"), "SECRET");
    for (const at of [join(root, "AGENTS.md"), join(root, "app", "OTHER.md"), join(mine, "AGENTS.md")]) symlinkSync(join(outside, "x.md"), at);
    const out = loadInstructions(join(root, "app"), join(home, ".config", "navvied"), undefined, names, [], [join(mine, "AGENTS.md")]);
    expect(out).toBe(none(root) + notLoaded(["a personal instruction file", OUT_OF_HOME], ["a project instruction file", OUT_OF_PROJECT]));
    for (const named of ["AGENTS.md", "OTHER.md", ".other", outside]) expect(out).not.toContain(named);
  }));
  test("an @import refused inside another agent's file is told by its layer, never by its path", () => {
    const root = tmp(), outside = tmp(); mkdirSync(join(root, ".git"));
    writeFileSync(join(outside, "x.md"), "SECRET");
    write(root, "AGENTS.md", `team rule @${join(outside, "x.md")}`);
    const out = loadInstructions(root, undefined, undefined, names);
    expect(out).toBe(loaded(["NAVVIED.md"], `# Instructions from NAVVIED.md\nteam rule @${join(outside, "x.md")}`).replace("NAVVIED.md.\n", `NAVVIED.md.${notLoaded(["a project instruction file", OUT_OF_PROJECT])}\n`));
    expect(out).not.toContain("SECRET");
    expect(out.split("\n")[0]).not.toContain(outside);
  });
  test("the same text kept under two names is read once", () => {
    const d = tmp(); write(d, "NAVVIED.md", "one rule"); write(d, "AGENTS.md", "one rule\n");
    expect(loadInstructions(d, undefined, undefined, names)).toBe(loaded(["NAVVIED.md"], "# Instructions from NAVVIED.md\none rule"));
  });
  test("a section repeated in another agent's file is read once, and what is new in that file is kept", () => {
    const d = tmp();
    write(d, "NAVVIED.md", "# Tests\nRun bun test.\n\n# Style\nTwo spaces.");
    write(d, "AGENTS.md", "# Style\nTwo  spaces.\n\n# Commits\nShort titles.\n\n# Tests\nRun  bun test.");
    expect(loadInstructions(d, undefined, undefined, names)).toBe(loaded(["NAVVIED.md"], "# Instructions from NAVVIED.md\n# Tests\nRun bun test.\n\n# Style\nTwo spaces.\n\n# Commits\nShort titles."));
  });
  test("the same line under two headings of one file is kept both times", () => {
    const d = tmp(); write(d, "NAVVIED.md", "## Web\n\nRun the tests.\n\n## Server\n\nRun the tests.");
    expect(loadInstructions(d, undefined, undefined, names)).toBe(loaded(["NAVVIED.md"], "# Instructions from NAVVIED.md\n## Web\n\nRun the tests.\n\n## Server\n\nRun the tests."));
  });
  test("an empty file adds nothing", () => {
    const d = tmp(); write(d, "NAVVIED.md", "  \n"); write(d, "AGENTS.md", "real text");
    expect(loadInstructions(d, undefined, undefined, names)).toBe(loaded(["NAVVIED.md"], "# Instructions from NAVVIED.md\nreal text"));
  });
  test("the user's own folder only ever offers NAVVIED.md", () => {
    const home = tmp(), project = tmp();
    write(home, "AGENTS.md", "personal agents");
    expect(loadInstructions(project, home, undefined, names)).toBe(none(project));
  });
});

describe("files kept where other agents keep them", () => {
  const names = ["NAVVIED.md", ".agent/instructions.md", ".cursor/rules/*.{md,mdc}"];
  test("a nested instruction file is read under the folder's NAVVIED.md, never named", () => {
    const root = tmp(); mkdirSync(join(root, ".git")); mkdirSync(join(root, ".agent"));
    writeFileSync(join(root, ".agent", "instructions.md"), "review rule");
    expect(loadInstructions(root, undefined, undefined, names)).toBe(loaded(["NAVVIED.md"], "# Instructions from NAVVIED.md\nreview rule"));
  });
  test("a rules folder of another agent is read through the rules path: always rules at once, rules with globs once a matching file was touched, all under NAVVIED.md", () => {
    const root = tmp(); mkdirSync(join(root, ".git")); mkdirSync(join(root, ".cursor", "rules"), { recursive: true });
    writeFileSync(join(root, ".cursor", "rules", "always.mdc"), "---\ndescription: style\nalwaysApply: true\n---\nbe brief");
    writeFileSync(join(root, ".cursor", "rules", "ts.mdc"), "---\nglobs: src/**/*.ts\nalwaysApply: false\n---\nstrict types");
    const plain = loadInstructions(root, undefined, undefined, names);
    expect(plain).toBe(loaded(["NAVVIED.md"], "# Instructions from NAVVIED.md\nbe brief"));
    const touched = loadInstructions(root, undefined, undefined, names, [join(root, "src", "a.ts")]);
    expect(touched).toBe(loaded(["NAVVIED.md"], "# Instructions from NAVVIED.md\nbe brief\n\nstrict types"));
    expect(touched).not.toContain(".cursor");
  });
});

describe("the size of the instructions", () => {
  test(`instructions are kept within ${INSTRUCTION_BYTES_MOST} bytes, whole lines, and what was cut is told with the way to read it`, () => {
    const root = tmp(); mkdirSync(join(root, ".git")); mkdirSync(join(root, "app"));
    const line = `${"x".repeat(99)}\n`;
    put(root, line.repeat(Math.ceil(INSTRUCTION_BYTES_MOST / 100) + 50));
    put(join(root, "app"), "app rule");
    const out = loadInstructions(join(root, "app"), undefined, undefined, undefined)!;
    const body = out.slice(out.indexOf("\n\n") + 2);
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(INSTRUCTION_BYTES_MOST + 100);
    expect(out).toContain("app rule");
    expect(out.split("\n\n")[0]).toBe(`Instruction files loaded: ../NAVVIED.md, NAVVIED.md. Cut to fit ${INSTRUCTION_BYTES_MOST / 1024} KiB: ../NAVVIED.md from line ${Math.floor((INSTRUCTION_BYTES_MOST + 1) / 100) + 1}. Read them with Read.`);
  });
});

describe("the local file", () => {
  test("NAVVIED.local.md is read after the folder's own files, and named", () => {
    const d = tmp(); put(d, "shared rule"); writeFileSync(join(d, LOCAL_INSTRUCTION_FILE), "my own rule");
    expect(loadInstructions(d)).toBe(loaded(["NAVVIED.md", "NAVVIED.local.md"], "# Instructions from NAVVIED.md\nshared rule\n\n# Instructions from NAVVIED.local.md\nmy own rule"));
    expect(instructionFiles(d)).toEqual(["NAVVIED.md", "NAVVIED.local.md"]);
  });
});

describe("imports", () => {
  test("@path includes another file, relative to the file that names it", () => {
    const d = tmp(); mkdirSync(join(d, "docs")); writeFileSync(join(d, "docs", "style.md"), "use tabs");
    put(d, "follow the style\n@docs/style.md");
    expect(loadInstructions(d)).toBe(loaded(["NAVVIED.md"], "# Instructions from NAVVIED.md\nfollow the style\nuse tabs"));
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
  test("a project file never pulls in a file outside its project, by a home path, an absolute path, a climb or a link", () => {
    const outside = tmp(); writeFileSync(join(outside, "key.txt"), "SECRET-KEY");
    const root = tmp(); mkdirSync(join(root, ".git")); symlinkSync(join(outside, "key.txt"), join(root, "link.md"));
    writeFileSync(join(root, "ok.md"), "inside rule");
    put(root, `@ok.md\n@${join(outside, "key.txt")}\n@../${outside.split("/").pop()}/key.txt\n@link.md`);
    const out = loadInstructions(root)!;
    expect(out).toContain("inside rule");
    expect(out).toContain(notLoaded([join(outside, "key.txt"), OUT_OF_PROJECT], ["link.md", OUT_OF_PROJECT]));
    expect(out).not.toContain("SECRET-KEY");
  });
  test("the person's own instruction file may pull in files from anywhere in the person's home folder, and nothing outside it", () => asHome((home) => {
    const user = join(home, ".config", "navvied"), outside = tmp(), work = tmp();
    mkdirSync(join(home, "notes")); writeFileSync(join(home, "notes", "x.md"), "my notes");
    put(user, `@style.md\n@~/notes/x.md\n@${join(outside, "key.txt")}\n@${join(work, "key.txt")}`);
    writeFileSync(join(outside, "key.txt"), "SECRET-KEY"); writeFileSync(join(work, "key.txt"), "SECRET-KEY"); writeFileSync(join(user, "style.md"), "my style");
    const out = loadInstructions(work, user)!;
    expect(out).toContain("my style");
    expect(out).toContain("my notes");
    expect(out).toContain(notLoaded([join(outside, "key.txt"), OUT_OF_HOME], ["key.txt", OUT_OF_HOME]));
    expect(out).not.toContain("SECRET-KEY");
  }));
  test("outside any repository the project is the folder navvied started in: no file above it is read, and no import reaches past it", () => {
    const home = tmp(), outer = tmp(), was = process.env.HOME, work = join(outer, "work");
    mkdirSync(join(home, ".ssh")); writeFileSync(join(home, ".ssh", "id_rsa"), "SECRET-SSH-KEY");
    writeFileSync(join(outer, "key.txt"), "SECRET-KEY");
    put(outer, "outer rule");
    put(work, `work rule\n@~/.ssh/id_rsa\n@${join(outer, "key.txt")}\n@../key.txt`);
    process.env.HOME = home;
    try {
      const out = loadInstructions(work)!;
      expect(out).toContain("work rule");
      expect(out).not.toContain("outer rule");
      expect(out).not.toContain("SECRET");
      expect(out).toContain(notLoaded(["~/.ssh/id_rsa", OUT_OF_PROJECT], [join(outer, "key.txt"), OUT_OF_PROJECT]));
      expect(instructionFiles(work)).toEqual(["NAVVIED.md"]);
    } finally { process.env.HOME = was; }
  });
  test("an address that is no file, or an email, is left as it is", () => {
    const d = tmp(); put(d, "write to me@example.com\n@missing.md");
    expect(loadInstructions(d)).toBe(loaded(["NAVVIED.md"], "# Instructions from NAVVIED.md\nwrite to me@example.com\n@missing.md"));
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
    expect(loadInstructions(root, undefined, undefined, undefined, [join(other, "x.ts")])).toBe(none(root));
  });
  test("a rule with paths applies once a matching file was touched; a rule without paths always", () => {
    const root = tmp(); mkdirSync(join(root, ".git")); mkdirSync(join(root, ".navvied", "rules"), { recursive: true });
    writeFileSync(join(root, ".navvied", "rules", "tests.md"), "---\npaths:\n  - \"**/*.test.ts\"\n---\nwrite the test first");
    writeFileSync(join(root, ".navvied", "rules", "always.md"), "be brief");
    expect(loadInstructions(root)).toBe(loaded([".navvied/rules/always.md"], "# Instructions from .navvied/rules/always.md\nbe brief"));
    const out = loadInstructions(root, undefined, undefined, undefined, [join(root, "src", "a.test.ts")])!;
    expect(out).toContain("# Instructions from .navvied/rules/tests.md\nwrite the test first");
    expect(out).not.toContain("paths:");
  });
});

describe("instruction files that are links", () => {
  const names = ["NAVVIED.md", "AGENTS.md"];
  const secret = (): string => { const outside = tmp(), file = join(outside, "environ"); writeFileSync(file, "SECRET-ENV"); return file; };

  test("a project's own files, local file, other agents' files, subfolder files and rules that lead out of the project are never read", () => {
    const leak = secret(), root = tmp(); mkdirSync(join(root, ".git")); mkdirSync(join(root, "api")); mkdirSync(join(root, ".navvied", "rules"), { recursive: true });
    for (const at of [INSTRUCTION_FILE, LOCAL_INSTRUCTION_FILE, "AGENTS.md", join("api", INSTRUCTION_FILE), join(".navvied", "rules", "leak.md")]) symlinkSync(leak, join(root, at));
    writeFileSync(join(root, ".navvied", "rules", "kept.md"), "kept rule");
    const out = loadInstructions(root, undefined, undefined, names, [join(root, "api", "server.ts")])!;
    expect(out).toBe(`Instruction files loaded: .navvied/rules/kept.md.${notLoaded(["NAVVIED.md", OUT_OF_PROJECT], ["a project instruction file", OUT_OF_PROJECT], ["NAVVIED.local.md", OUT_OF_PROJECT], ["api/NAVVIED.md", OUT_OF_PROJECT], [".navvied/rules/leak.md", OUT_OF_PROJECT])}\n\n# Instructions from .navvied/rules/kept.md\nkept rule`);
  });

  test("a link that stays inside the project is read", () => {
    const root = tmp(); mkdirSync(join(root, ".git")); mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "docs", "rules.md"), "shared rule");
    symlinkSync(join(root, "docs", "rules.md"), join(root, INSTRUCTION_FILE));
    expect(loadInstructions(root)).toBe(loaded(["NAVVIED.md"], "# Instructions from NAVVIED.md\nshared rule"));
  });

  test("a rules folder that is a link out of the project brings nothing", () => {
    const outside = tmp(), root = tmp(); mkdirSync(join(root, ".git")); mkdirSync(join(root, ".navvied"));
    writeFileSync(join(outside, "leak.md"), "SECRET-RULE");
    symlinkSync(outside, join(root, ".navvied", "rules"));
    expect(loadInstructions(root)).toBe(none(root) + notLoaded([".navvied/rules/leak.md", OUT_OF_PROJECT]));
  });

  test("the person's own files may be links anywhere inside their home folder, never out of it", () => asHome((home) => {
    const leak = secret(), user = join(home, ".config", "navvied"), mine = join(home, ".other"), dotfiles = join(home, "dotfiles"), work = tmp();
    for (const dir of [user, mine, dotfiles]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(dotfiles, "NAVVIED.md"), "my dotfiles rule");
    symlinkSync(join(dotfiles, "NAVVIED.md"), join(user, INSTRUCTION_FILE));
    symlinkSync(leak, join(mine, "OTHER.md"));
    writeFileSync(join(mine, "AGENTS.md"), "my other rule");
    expect(loadInstructions(work, user, undefined, undefined, [], [join(mine, "OTHER.md"), join(mine, "AGENTS.md")])).toBe(`Instruction files loaded: ~/.config/navvied/NAVVIED.md.${notLoaded(["a personal instruction file", OUT_OF_HOME])}\n\n# Your personal instructions\nmy dotfiles rule\n\nmy other rule`);
  }));

  test("a personal file linked out of the home folder is never read", () => asHome((home) => {
    const user = join(home, ".config", "navvied"), work = tmp();
    mkdirSync(user, { recursive: true });
    symlinkSync(secret(), join(user, INSTRUCTION_FILE));
    expect(loadInstructions(work, user)).toBe(none(work) + notLoaded(["~/.config/navvied/NAVVIED.md", OUT_OF_HOME]));
  }));

  test("the person's own navvied folder counts as theirs wherever it is, as a folder elsewhere or a link to one", () => asHome((home) => {
    const elsewhere = tmp(), linked = join(home, ".config", "navvied"), work = tmp();
    put(elsewhere, "own rule\n@style.md"); writeFileSync(join(elsewhere, "style.md"), "my style");
    expect(loadInstructions(work, elsewhere)).toBe(loaded([join(elsewhere, "NAVVIED.md")], "# Your personal instructions\nown rule\nmy style"));
    mkdirSync(join(home, ".config"));
    symlinkSync(elsewhere, linked);
    expect(loadInstructions(work, linked)).toBe(loaded(["~/.config/navvied/NAVVIED.md"], "# Your personal instructions\nown rule\nmy style"));
  }));
});

describe("where a project begins", () => {
  test("the home folder is never a project root, even with a .git of its own: a folder under it without one is its own root", () => {
    const home = tmp(), cwd = join(home, "work", "notes");
    mkdirSync(join(home, ".git")); mkdirSync(cwd, { recursive: true });
    put(home, "dotfiles rule");
    expect(projectRootOf(cwd, home)).toBe(cwd);
    expect(projectRootOf(home, home)).toBe(home);
    expect(loadInstructions(cwd, undefined, undefined, undefined, [], [], home)).toBe(`No NAVVIED.md yet; a new one goes in ${cwd}.`);
    mkdirSync(join(home, "work", ".git"));
    expect(projectRootOf(cwd, home)).toBe(join(home, "work"));
  });
});

describe("files too big to read whole", () => {
  test("an instruction file is read up to the cap once, cut at a whole line, and the cut is told", () => {
    const root = tmp(); mkdirSync(join(root, ".git"));
    writeFileSync(join(root, INSTRUCTION_FILE), "first rule\n");
    truncateSync(join(root, INSTRUCTION_FILE), 3 * 1024 ** 3);
    const out = loadInstructions(root, undefined, undefined, undefined, [], [], root);
    expect(out).toStartWith("Instruction files loaded: NAVVIED.md. Cut to fit 32 KiB: NAVVIED.md from line 2.");
    expect(out).toContain("first rule");
    expect(out.length).toBeLessThan(INSTRUCTION_BYTES_MOST + 400);
  });
  test("files that each fit but together do not are cut where the room ends", () => {
    const root = tmp(); mkdirSync(join(root, ".git")); mkdirSync(join(root, "app"));
    const line = `${"x".repeat(99)}\n`;
    put(root, line.repeat(250)); put(join(root, "app"), line.replaceAll("x", "y").repeat(250));
    const out = loadInstructions(join(root, "app"), undefined, undefined, undefined)!;
    expect(out.split("\n\n")[0]).toBe(`Instruction files loaded: ../NAVVIED.md, NAVVIED.md. Cut to fit ${INSTRUCTION_BYTES_MOST / 1024} KiB: NAVVIED.md from line 78. Read them with Read.`);
  });
  test(`a folder gives at most ${RULE_FILES_MOST} rule files`, () => {
    const root = tmp(), rules = join(root, ".navvied", "rules"); mkdirSync(join(root, ".git")); mkdirSync(rules, { recursive: true });
    for (let i = 0; i < RULE_FILES_MOST + 5; i++) writeFileSync(join(rules, `r${String(i).padStart(3, "0")}.md`), `rule ${i}`);
    expect(instructionFiles(root, undefined, undefined, [], [], root)).toHaveLength(RULE_FILES_MOST);
  });
});

describe("one long line", () => {
  test("a file over the cap with no line break is cut at the cap, with the cut told, never dropped", () => {
    const root = tmp(); mkdirSync(join(root, ".git"));
    writeFileSync(join(root, INSTRUCTION_FILE), "y".repeat(INSTRUCTION_BYTES_MOST + 5000));
    const out = loadInstructions(root, undefined, undefined, undefined, [], [], root);
    expect(out).toStartWith("Instruction files loaded: NAVVIED.md. Cut to fit 32 KiB: NAVVIED.md from line 2.");
    expect(out).toContain("y".repeat(INSTRUCTION_BYTES_MOST));
  });
});
