import { describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { desktopVersion, setVersion, versionFiles, versionMismatches } from "../scripts/release-version.ts";

const ROOT = resolve(import.meta.dir, "..", "..", "..");
const SCRIPT = resolve(import.meta.dir, "..", "scripts", "release-version.ts");
const release = (): string => JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;

const packageCount = (dir: string): number => versionFiles(dir).filter((f) => f.startsWith("packages/") && f.endsWith("/package.json")).length;

const BUN_LOCK = "bun.lock";
const lockOf = (dir: string): string => {
  const workspaces = versionFiles(dir).filter((f) => f.startsWith("packages/") && f.endsWith("/package.json")).map((f) => {
    const pkg = JSON.parse(readFileSync(join(dir, f), "utf8")) as { name: string; version: string };
    return `    "${dirname(f)}": {\n      "name": "${pkg.name}",\n      "version": "${pkg.version}",\n    },\n`;
  });
  return `{\n  "lockfileVersion": 1,\n  "workspaces": {\n${workspaces.join("")}  },\n}\n`;
};
const copyOfVersionFiles = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "release-version-"));
  for (const f of versionFiles(ROOT).filter((f) => f !== BUN_LOCK)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); cpSync(join(ROOT, f), join(dir, f)); }
  writeFileSync(join(dir, BUN_LOCK), lockOf(dir));
  return dir;
};

describe("the desktop app's version for a release", () => {
  test("three numbers stay as they are; a fourth becomes the numeric build that Windows shows as the fourth number", () => {
    expect(desktopVersion("0.4.5")).toBe("0.4.5");
    expect(desktopVersion("0.4.5.1")).toBe("0.4.5+1");
    expect(desktopVersion("1.20.300.65535")).toBe("1.20.300+65535");
  });

  test("anything that is not three or four plain numbers, or a fourth the Windows installers cannot hold, is refused", () => {
    for (const bad of ["0.4", "v0.4.5", "0.4.5.0", "0.4.5.65536", "01.4.5", "0.4.5-1", "0.4.5+1", "0.4.5.1.2", "0.4.5.01", ""]) expect(() => desktopVersion(bad)).toThrow(/not a release name/);
  });
});

describe("one version across the repository", () => {
  test("every package carries the release name and the desktop crates and app carry its desktop version", () => {
    expect(versionMismatches(ROOT, release())).toEqual([]);
  });

  test("setting a four-number release writes the name to every package, the desktop version to the app, its crates and their lock, takes the version out of bun.lock, which keeps only a semver, and changes nothing else", () => {
    const dir = copyOfVersionFiles();
    setVersion(dir, "0.4.5");
    const lockBefore = readFileSync(join(dir, "packages/desktop/Cargo.lock"), "utf8");
    setVersion(dir, "0.4.5.1");
    expect(versionMismatches(dir, "0.4.5.1")).toEqual([]);
    expect(JSON.parse(readFileSync(join(dir, "packages/cli/package.json"), "utf8")).version).toBe("0.4.5.1");
    expect(JSON.parse(readFileSync(join(dir, "packages/desktop/src-tauri/tauri.conf.json"), "utf8")).version).toBe("0.4.5+1");
    const lockAfter = readFileSync(join(dir, "packages/desktop/Cargo.lock"), "utf8");
    const changed = lockAfter.split("\n").filter((l, i) => l !== lockBefore.split("\n")[i]);
    expect(changed).toEqual(['version = "0.4.5+1"', 'version = "0.4.5+1"']);
    expect(readFileSync(join(dir, "bun.lock"), "utf8")).not.toMatch(/"version": "/);
    setVersion(dir, "0.4.6");
    expect(versionMismatches(dir, "0.4.6")).toEqual([]);
    expect(readFileSync(join(dir, "bun.lock"), "utf8").match(/"version": "0\.4\.6"/g)?.length).toBe(packageCount(dir));
    rmSync(dir, { recursive: true, force: true });
  });

  test("a file left on another version is named", () => {
    const dir = copyOfVersionFiles();
    setVersion(dir, "0.4.5.1");
    const conf = join(dir, "packages/desktop/src-tauri/tauri.conf.json");
    writeFileSync(conf, readFileSync(conf, "utf8").replace('"version": "0.4.5+1"', '"version": "0.4.5.1"'));
    expect(versionMismatches(dir, "0.4.5.1")).toEqual(["packages/desktop/src-tauri/tauri.conf.json: 0.4.5.1, not 0.4.5+1"]);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("the release workflow's check", () => {
  const check = (tag: string, cwd = ROOT) => Bun.spawnSync(["bun", SCRIPT, "check", tag], { cwd, stdout: "pipe", stderr: "pipe" });
  test("passes the tag of the version in the code and refuses any other", () => {
    expect(check(`v${release()}`).exitCode).toBe(0);
    const other = check("v9.9.9.9");
    expect(other.exitCode).toBe(1);
    expect(other.stderr.toString()).toContain("not 9.9.9+9");
    expect(check(release()).exitCode).toBe(2);
  });
});
