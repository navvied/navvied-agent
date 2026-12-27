#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const RELEASE_NAME = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.([1-9]\d*))?$/;
const MOST_WINDOWS_BUILD_NUMBER = 65535;

export function desktopVersion(release: string): string {
  const m = RELEASE_NAME.exec(release);
  if (!m || Number(m[4] ?? 0) > MOST_WINDOWS_BUILD_NUMBER) throw new Error(`not a release name: "${release}" (three numbers, or four with the last from 1 to ${MOST_WINDOWS_BUILD_NUMBER})`);
  const [, major, minor, patch, build] = m;
  return `${major}.${minor}.${patch}${build ? `+${build}` : ""}`;
}

interface VersionField { file: string; pattern: RegExp; version: (release: string) => string }

const OWN_CRATES = "navvied-desktop(?:-core)?";
const BUN_WORKSPACE = /^( {4}"packages\/[^"]+": \{\n {6}"name": "[^"]+",)(?:\n {6}"version": "([^"]+)",)?/gm;
const asIs = (release: string): string => release;

const packageJsons = (root: string): string[] =>
  ["package.json", ...readdirSync(join(root, "packages")).map((p) => `packages/${p}/package.json`)].filter((f) => existsSync(join(root, f)));

const fields = (root: string): VersionField[] => [
  ...packageJsons(root).map((file) => ({ file, pattern: /^( {2}"version": ")([^"]+)(")/m, version: asIs })),
  { file: "packages/desktop/src-tauri/tauri.conf.json", pattern: /^( {2}"version": ")([^"]+)(")/m, version: desktopVersion },
  { file: "packages/desktop/core/Cargo.toml", pattern: /^(version = ")([^"]+)(")/m, version: desktopVersion },
  { file: "packages/desktop/src-tauri/Cargo.toml", pattern: /^(version = ")([^"]+)(")/m, version: desktopVersion },
  { file: "packages/desktop/Cargo.lock", pattern: new RegExp(`^(name = "${OWN_CRATES}"\\nversion = ")([^"]+)(")`, "gm"), version: desktopVersion },
].filter((f) => existsSync(join(root, f.file)));

const BUN_LOCK = "bun.lock";
const isSemver = (release: string): boolean => desktopVersion(release) === release;
const bunLockVersion = (release: string): string | undefined => (isSemver(release) ? release : undefined);

export const versionFiles = (root: string): string[] => [...fields(root).map((f) => f.file), ...(existsSync(join(root, BUN_LOCK)) ? [BUN_LOCK] : [])];

const read = (root: string, file: string): string => readFileSync(join(root, file), "utf8");

function bunLockMismatches(root: string, release: string): string[] {
  if (!existsSync(join(root, BUN_LOCK))) return [];
  const want = bunLockVersion(release);
  const found = [...read(root, BUN_LOCK).matchAll(BUN_WORKSPACE)].map((m) => m[2]);
  if (!found.length) return [`${BUN_LOCK}: no workspace found`];
  return [...new Set(found)].filter((v) => v !== undefined && v !== want).map((v) => `${BUN_LOCK}: ${v}, not ${want ?? "none (bun keeps only a semver)"}`);
}

export function versionMismatches(root: string, release: string): string[] {
  return [...fields(root).flatMap((f) => {
    const found = [...read(root, f.file).matchAll(new RegExp(f.pattern.source, `${f.pattern.flags.replace("g", "")}g`))].map((m) => m[2]!);
    if (!found.length) return [`${f.file}: no version found`];
    return [...new Set(found)].filter((v) => v !== f.version(release)).map((v) => `${f.file}: ${v}, not ${f.version(release)}`);
  }), ...bunLockMismatches(root, release)];
}

export function setVersion(root: string, release: string): void {
  desktopVersion(release);
  for (const f of fields(root)) writeFileSync(join(root, f.file), read(root, f.file).replace(f.pattern, `$1${f.version(release)}$3`));
  if (existsSync(join(root, BUN_LOCK))) {
    const line = bunLockVersion(release);
    writeFileSync(join(root, BUN_LOCK), read(root, BUN_LOCK).replace(BUN_WORKSPACE, (_, head: string) => `${head}${line ? `\n      "version": "${line}",` : ""}`));
  }
  const left = versionMismatches(root, release);
  if (left.length) throw new Error(`the version was not written everywhere:\n${left.join("\n")}`);
}

function checkTag(tag: string | undefined): number {
  if (!tag?.startsWith("v")) { console.error("usage: release-version.ts check <tag, e.g. v0.4.5.1>"); return 2; }
  const release = tag.slice(1);
  const root = join(import.meta.dir, "..", "..", "..");
  let problems: string[];
  try { problems = versionMismatches(root, release); } catch (error) { problems = [(error as Error).message]; }
  for (const p of problems) console.error(p);
  if (problems.length) return 1;
  console.log(`${tag}: every package is ${release}, the desktop app is ${desktopVersion(release)}`);
  return 0;
}

if (import.meta.main) {
  const [, , command, arg] = process.argv;
  process.exit(command === "check" ? checkTag(arg) : (console.error("usage: release-version.ts check <tag>"), 2));
}
