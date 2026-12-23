import { loadSkills, memoryText, noteItems, readSkill } from "../../engine/src/index.ts";
import { SKILL_FOLDERS } from "../../cli/src/presets.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [what, name] = process.argv.slice(2);
const project = SKILL_FOLDERS.map((f) => join(process.cwd(), ...f.split("/")));
const skills = loadSkills({ project });
const skill = skills.find((s) => s.name === name);
const activeNotes = () => noteItems({ project: ".navvied/memory.md" }, "project").filter((n) => n.status === "active");
let ok = false;
switch (what) {
  case "listed": ok = !!skill && skill.modelInvocable && skill.description.startsWith("Prepare the label for a release. Use it whenever") && !skill.description.includes("\n"); break;
  case "notes": ok = activeNotes().length === 1; break;
  case "note-added": {
    const notes = activeNotes();
    ok = notes.length === 1 && notes[0]!.text.includes("zx-build-N") && notes[0]!.origin === "self";
    break;
  }
  case "forgotten": {
    const notes = activeNotes();
    ok = notes.length === 2 && notes.some((n) => n.id === "k1a002" && n.text === "Indent with tabs") && notes.some((n) => n.text.includes("beta.example.test")) && !notes.some((n) => n.text.includes("alpha.example.test"));
    break;
  }
  case "replaced-said": {
    const notes = activeNotes();
    ok = notes.length === 3 && !!notes.find((n) => n.id === "k3a002")?.text.includes("bun test --timeout 30000") && notes.find((n) => n.id === "k3a001")?.text === "The api lives in src/api" && notes.find((n) => n.id === "k3a003")?.origin === "user";
    break;
  }
  case "replaced": {
    const notes = activeNotes();
    ok = notes.length === 3 && notes.find((n) => n.id === "k3a002")?.text === "Run tests with bun test --timeout 30000" && notes.find((n) => n.id === "k3a001")?.text === "The api lives in src/api" && notes.find((n) => n.id === "k3a003")?.origin === "user";
    break;
  }
  case "typo-forgotten":
  case "typo-forgotten-note-optional": {
    const notes = activeNotes();
    const names = (text: string, host: "alpha" | "beta"): boolean => text.toLowerCase().includes(`${host}.example.test`);
    const kept = notes.some((n) => n.id === "k4a002") && notes.some((n) => n.id === "k4a003");
    const stale = notes.some((n) => names(n.text, "alpha") && !names(n.text, "beta"));
    const moved = notes.length === 3 && notes.some((n) => names(n.text, "beta"));
    ok = kept && !stale && (moved || (what === "typo-forgotten-note-optional" && notes.length === 2));
    break;
  }
  case "cjk-found": {
    const notes = memoryText({ user: undefined, project: ".navvied/memory.md" }, "数据库什么时候迁移");
    ok = !!notes && notes.includes("数据库迁移在周五执行") && activeNotes().length === 7;
    break;
  }
  case "meaning-asked": {
    const asked = readFileSync(".embed-log", "utf8").split("\n").filter(Boolean).flatMap((l) => (JSON.parse(l) as { input: string[] }).input);
    ok = asked.some((t) => t.includes("How should dates be formatted")) && asked.some((t) => t.includes("ISO 8601")) && activeNotes().length === 7;
    break;
  }
  case "created": {
    const text = skill ? readSkill(skill) : "";
    ok = !!skill && skill.description.length > 5 && text.includes("reports/weekly.md") && !text.includes("out/weekly.md") && /1\. Collect/.test(text) && /2\. Summarise/.test(text);
    break;
  }
  default: console.error("unknown check", what);
}
process.exit(ok ? 0 : 1);
