import { readdirSync } from "node:fs";
import { directlyIn, git, type Repository } from "../repository.ts";
import { join } from "node:path";
import { run } from "./util.ts";

export const MOST_SCANNED = 100_000;
const SKIP_DIRS = new Set(["node_modules", ".git"]);

export interface Listing { files: string[]; partial: boolean; by: "rg" | "git" | "walk" }

const has = (program: string): boolean => Bun.which(program, { PATH: process.env.PATH ?? "" }) !== null;
export async function listFiles(root: string, o: { hidden: boolean; signal: AbortSignal; repository?: Repository | undefined }): Promise<Listing> {
  const base = { cwd: root, signal: o.signal, timeoutMs: 60_000, maxOutput: 50_000_000 };
  if (has("rg")) {
    const r = await run(["rg", "--files", "--no-messages", ...(o.hidden ? ["--hidden"] : []), "-g", "!.git", "-g", "!node_modules"], base);
    if (r.code === 0 || r.code === 1) return cut(r.output.split("\n"), "rg");
  }
  if (has("git") && o.repository && directlyIn(o.repository, root)) {
    const r = await git(o.repository, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root });
    if (r.ok) return cut(r.out.split("\0").filter((f) => !f.split("/").some((p) => SKIP_DIRS.has(p)) && (o.hidden || !f.split("/").some((p) => p.startsWith(".")))), "git");
  }
  const files: string[] = [];
  const walk = (dir: string, rel: string): void => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (files.length > MOST_SCANNED) return;
      if (SKIP_DIRS.has(e.name) || (!o.hidden && e.name.startsWith("."))) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(dir, e.name), r); else if (e.isFile()) files.push(r);
    }
  };
  try { walk("", ""); } catch { }
  return cut(files, "walk");
}

function cut(files: string[], by: Listing["by"]): Listing {
  const all = files.map((f) => f.replace(/\\/g, "/").replace(/^\.\//, "")).filter(Boolean);
  return { files: all.slice(0, MOST_SCANNED), partial: all.length > MOST_SCANNED, by };
}
