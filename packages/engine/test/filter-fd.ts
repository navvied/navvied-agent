import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Launch } from "../src/sandbox/index.ts";

export function withFilterFd<T>(launch: Launch, start: (stdio: ["ignore", "pipe", "pipe", number | "ignore"]) => T): T {
  if (!launch.confined || !launch.filter) return start(["ignore", "pipe", "pipe", "ignore"]);
  const dir = mkdtempSync(join(tmpdir(), "navvied-filter-fd-"));
  const file = join(dir, "filter");
  writeFileSync(file, launch.filter);
  const fd = openSync(file, "r");
  rmSync(dir, { recursive: true, force: true });
  try { return start(["ignore", "pipe", "pipe", fd]); } finally { closeSync(fd); }
}
