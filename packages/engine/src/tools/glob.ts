import { statSync } from "node:fs";
import { join } from "node:path";
import type { Tool } from "../types.ts";
import { leftOutNote, listFiles } from "./file-list.ts";
import { clip, firstLines, place, str } from "./util.ts";

const MOST_FILES = 100;

function matching(files: string[], said: string, root: string): { files: string[]; note: string } {
  const slashed = said.replaceAll("\\", "/"), base = `${root.replaceAll("\\", "/")}/`;
  const pattern = (slashed.startsWith(base) ? slashed.slice(base.length) : slashed).replace(/^(\.?\/)+/, "").replace(/\/$/, "");
  const by = (p: string): string[] => { const g = new Bun.Glob(p); return files.filter((f) => g.match(f)); };
  const exact = by(pattern);
  if (exact.length) return { files: exact, note: "" };
  const wild = /[*?[{]/.test(pattern), lower = pattern.toLowerCase();
  const others: [string, () => string[]][] = [
    [`in the folder ${pattern}`, () => (wild ? [] : by(`${pattern}/**`))],
    ["in any folder", () => by(`**/${pattern}`)],
    [`with ${pattern} in the path`, () => (wild ? [] : files.filter((f) => f.toLowerCase().includes(lower)))],
  ];
  for (const [where, find] of others) { const some = find(); if (some.length) return { files: some, note: `\n[nothing is exactly ${pattern}; these are ${where}]` }; }
  return { files: [], note: "" };
}

export const glob: Tool = {
  name: "Glob",
  path: { in: "path" },
  readOnly: true,
  description: 'Find files: "src/**/*.ts".',
  parameters: {
    type: "object",
    properties: { pattern: { type: "string" }, path: { type: "string" } },
    required: ["pattern"],
  },
  title: (a) => `Find files: ${str(a.pattern)}`,
  async run(a, ctx) {
    const root = place(ctx, a.path ?? ".");
    const pattern = str(a.pattern);
    if (!pattern) return "Error: empty pattern.";
    const listing = await listFiles(root, { hidden: a.hidden === true || /(^|\/)\./.test(pattern), signal: ctx.signal, repository: ctx.repository });
    const found: { path: string; mtime: number }[] = [];
    const { files, note } = matching(listing.files, pattern, root);
    for (const file of files) {
      try { found.push({ path: file, mtime: statSync(join(root, file)).mtimeMs }); } catch { continue; }
    }
    if (!found.length) return `No files matched.${listing.partial ? " The search stopped early: too many files; give a folder in path." : ""}${leftOutNote(root)}`;
    found.sort((x, y) => y.mtime - x.mtime || (x.path < y.path ? -1 : 1));
    return clip(firstLines(found.map((f) => f.path).join("\n"), MOST_FILES, "files", "add a folder to the pattern or a narrower one") + (listing.partial ? "\n[the search stopped early: too many files]" : "") + note + leftOutNote(root));
  },
};
