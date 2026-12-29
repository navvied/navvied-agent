import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { UserNamespace } from "../src/sandbox/userns.ts";
import { removeTree } from "../../protocol/test/support/cleanup.ts";

const canUnshare = process.platform === "linux" && Bun.spawnSync(["unshare", "--user", "true"], { stderr: "ignore" }).exitCode === 0;
const kept = process.env.PATH;
afterEach(() => { process.env.PATH = kept; });

test.skipIf(!canUnshare)("a namespace whose users are not set up yet is not handed to a command, which could not start in it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "navvied-space-")), space = new UserNamespace();
  writeFileSync(join(dir, "bwrap"), "#!/bin/sh\nexec unshare --user cat\n", { mode: 0o755 });
  process.env.PATH = `${dir}${delimiter}${kept}`;
  expect(space.file()).toBeUndefined();
  space.close();
  await removeTree(dir);
});
