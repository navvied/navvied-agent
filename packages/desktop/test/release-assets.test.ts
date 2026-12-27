import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CLI_TARGETS, compareAssets, releaseAssets, updateFiles } from "../scripts/release-assets.ts";

const scripts = resolve(import.meta.dir, "..", "scripts");
const all = releaseAssets("1.2.3");

describe("the files a release must hold", () => {
  test("every command-line build, every installer, what the updater needs and latest.json, 25 in all", () => {
    expect(all).toHaveLength(25);
    expect(new Set(all).size).toBe(25);
    expect(all).toEqual(expect.arrayContaining(["navvied-linux-x64", "navvied-windows-x64.exe", "SHA256SUMS", "install.sh", "install.ps1", "latest.json", "SHA256SUMS-desktop",
      "navvied-desktop-1.2.3-linux-x64.deb", "navvied-desktop-1.2.3-linux-x64.AppImage", "navvied-desktop-1.2.3-windows-x64-setup.exe",
      "navvied-desktop-1.2.3-macos-arm64.dmg", "navvied-desktop-1.2.3-macos-x64.dmg", "navvied-desktop-1.2.3-macos-x64.app.tar.gz.sig"]));
    expect(CLI_TARGETS).toHaveLength(9);
  });
  test("one missing file and one file nobody expects are both named", () => {
    expect(compareAssets(all, "1.2.3")).toEqual({ missing: [], unexpected: [] });
    expect(compareAssets(all.filter((n) => !n.endsWith("macos-x64.dmg")), "1.2.3")).toEqual({ missing: ["navvied-desktop-1.2.3-macos-x64.dmg"], unexpected: [] });
    expect(compareAssets([...all, "stray.txt"], "1.2.3")).toEqual({ missing: [], unexpected: ["stray.txt"] });
  });
  const check = (names: string[]) => Bun.spawnSync(["bun", join(scripts, "release-assets.ts"), "check", "1.2.3"], { stdin: new TextEncoder().encode(names.join("\n") + "\n") });
  test("the check a workflow runs fails on a short set and passes on the whole one", () => {
    expect(check(all).exitCode).toBe(0);
    const short = check(all.slice(1));
    expect(short.exitCode).toBe(1);
    expect(short.stderr.toString()).toContain(`missing: ${all[0]}`);
    expect(check([]).exitCode).toBe(1);
  });
});

describe("latest.json", () => {
  const assemble = (names: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "manifest-"));
    for (const n of names) writeFileSync(join(dir, n), `signature of ${n}\n`);
    const run = Bun.spawnSync(["bun", join(scripts, "assemble-update-manifest.ts"), "v1.2.3"], { cwd: dir });
    let manifest: { version: string; platforms: Record<string, { url: string; signature: string }> } | undefined;
    try { manifest = JSON.parse(readFileSync(join(dir, "latest.json"), "utf8")); } catch { manifest = undefined; }
    rmSync(dir, { recursive: true, force: true });
    return { code: run.exitCode, err: run.stderr.toString(), manifest };
  };
  const built = all.filter((n) => n.startsWith("navvied-desktop-"));
  test("names all four systems the updater serves", () => {
    const r = assemble(built);
    expect(r.code).toBe(0);
    expect(Object.keys(r.manifest!.platforms).sort()).toEqual(["darwin-aarch64", "darwin-x86_64", "linux-x86_64", "windows-x86_64"]);
    expect(r.manifest!.platforms["darwin-x86_64"]!.url).toBe("https://github.com/navvied/navvied-agent/releases/download/v1.2.3/navvied-desktop-1.2.3-macos-x64.app.tar.gz");
  });
  test("is not written when any system's signature or file is missing, or nothing was signed", () => {
    for (const lost of ["navvied-desktop-1.2.3-macos-x64.app.tar.gz.sig", "navvied-desktop-1.2.3-linux-x64.AppImage"]) {
      const r = assemble(built.filter((n) => n !== lost));
      expect(r.code).not.toBe(0);
      expect(r.manifest).toBeUndefined();
    }
    expect(assemble(built.filter((n) => !n.endsWith(".sig"))).code).not.toBe(0);
  });
});

describe("the manifest the updater reads", () => {
  const assemble = (drop: (file: string) => boolean, dir = mkdtempSync(join(tmpdir(), "t28-manifest-")), release = "1.2.3") => {
    for (const [system, f] of Object.entries(updateFiles(release))) {
      if (!drop(f)) writeFileSync(join(dir, f), "artifact");
      if (!drop(`${f}.sig`)) writeFileSync(join(dir, `${f}.sig`), `dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmb3Ig${system}`);
    }
    const run = Bun.spawnSync(["bun", join(scripts, "assemble-update-manifest.ts"), `v${release}`], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    return { code: run.exitCode, manifest: existsSync(join(dir, "latest.json")) ? JSON.parse(readFileSync(join(dir, "latest.json"), "utf8")) : undefined };
  };
  test("names the version without its v, one signature and one URL per system, and every URL points at the tag", () => {
    const r = assemble(() => false);
    expect(r.code).toBe(0);
    expect(r.manifest.version).toBe("1.2.3");
    expect(r.manifest.release).toBe("1.2.3");
    expect(Object.keys(r.manifest.platforms).sort()).toEqual(Object.keys(updateFiles("1.2.3")).sort());
    for (const p of Object.values<any>(r.manifest.platforms)) {
      expect(p.signature).toMatch(/^dW50cnVzdGVk/);
      expect(p.url).toMatch(/^https:\/\/github\.com\/navvied\/navvied-agent\/releases\/download\/v1\.2\.3\//);
    }
    expect(new Date(r.manifest.pub_date).toISOString()).toBe(r.manifest.pub_date);
  });
  test("a four-number release gives the updater the desktop's semver and the command line the release name, with files named by the release", () => {
    const r = assemble(() => false, undefined, "0.4.5.1");
    expect(r.code).toBe(0);
    expect(r.manifest.version).toBe("0.4.5+1");
    expect(r.manifest.release).toBe("0.4.5.1");
    expect(r.manifest.platforms["windows-x86_64"].url).toBe("https://github.com/navvied/navvied-agent/releases/download/v0.4.5.1/navvied-desktop-0.4.5.1-windows-x64-setup.exe");
  });
  test("a tag that is not a release name writes nothing", () => {
    const r = assemble(() => false, undefined, "0.4.5.0");
    expect(r.code).not.toBe(0);
    expect(r.manifest).toBeUndefined();
  });
  test("is not written when any system's artifact, signature or both are missing", () => {
    const f = "navvied-desktop-1.2.3-macos-x64.app.tar.gz";
    for (const lost of [f, `${f}.sig`, `${Object.values(updateFiles("1.2.3"))[0]}.sig`]) {
      const r = assemble((file) => file === lost);
      expect(r.code).not.toBe(0);
      expect(r.manifest).toBeUndefined();
    }
  });
});
