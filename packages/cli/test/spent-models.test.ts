import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SpentModels } from "../src/spent-models.ts";

describe("a model whose limit for today is used up stays skipped across restarts, until the server's next day", () => {
  test("a mark written by one run is read by the next, and a mark of another day is gone", () => {
    const dir = mkdtempSync(join(tmpdir(), "navvied-spent-"));
    try {
      const file = join(dir, "spent-models.json");
      let day = "2026-12-26";
      new SpentModels(file, () => day).markSpent("raphael", day);
      expect(new SpentModels(file, () => day).spentOn("raphael")).toBe("2026-12-26");
      day = "2026-12-27";
      expect(new SpentModels(file, () => day).spentOn("raphael")).toBeUndefined();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
