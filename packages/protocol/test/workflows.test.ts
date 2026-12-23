import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const WORKFLOWS = join(import.meta.dir, "../../../.github/workflows");
const workflows = readdirSync(WORKFLOWS).filter((f) => f.endsWith(".yml")).map((f) => ({ name: f, text: readFileSync(join(WORKFLOWS, f), "utf8") }));

test("a computer of our own runs only pushes to the public repository, never a pull request", () => {
  const ownMachineLines = workflows.flatMap((w) => w.text.split("\n").filter((l) => l.includes("self-hosted")).map((line) => ({ file: w.name, line })));
  expect(ownMachineLines.map((l) => l.file)).toEqual([]);
  for (const { line } of ownMachineLines) {
    expect(line).toContain("github.event_name == 'push'");
    expect(line).toContain("github.repository == 'navvied/navvied-agent'");
  }
});

test("no workflow runs a pull request with the repository's own rights", () => {
  for (const w of workflows) expect(`${w.name}: ${w.text}`).not.toContain("pull_request_target");
});
