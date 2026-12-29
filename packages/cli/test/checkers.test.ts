import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHECKER_PINS, checkersFor } from "../src/checkers.ts";

const dirs: string[] = [];
const fresh = (): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), "navvied-checkers-"))); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function packed(version: string, entry = "langserver.index.js") {
  const d = fresh();
  mkdirSync(join(d, "package"));
  writeFileSync(join(d, "package", entry), `// ${version}\n`);
  Bun.spawnSync(["tar", "-czf", "a.tgz", "package"], { cwd: d });
  const bytes = readFileSync(join(d, "a.tgz")), url = `https://files.test/${version}.tgz`;
  const python = { called: "pyright", version, url, sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length, entry: ["package", "langserver.index.js"], for: "Python" };
  return { bytes, pins: { python, typescript: python } };
}

function source(local: string, version: string, o: { answer?: () => Response; entry?: string; off?: boolean } = {}) {
  const { bytes, pins } = packed(version, o.entry), asked: string[] = [], told: string[] = [], noted: string[] = [];
  const s = checkersFor({ env: { NAVVIED_LOCAL_DIR: local }, pins, ...(o.off ? { off: true } : {}), noted: (w) => noted.push(w), fetchFn: (async (url: string | URL | Request) => { asked.push(String(url)); return o.answer?.() ?? new Response(bytes); }) as typeof fetch });
  return { s, asked, told, noted, ask: () => s?.entry("python", (said) => told.push(said)), left: () => (existsSync(join(local, "checkers")) ? readdirSync(join(local, "checkers")) : []) };
}

describe("a checker that comes by itself", () => {
  test("is fetched once, does not hold up the one who asks, is said once, and is there from then on", async () => {
    const local = fresh(), c = source(local, "1.0.0");
    expect(c.ask()).toBeUndefined();
    expect(c.ask()).toBeUndefined();
    await c.s!.settled();
    expect(readFileSync(c.ask()!, "utf8")).toBe("// 1.0.0\n");
    expect(c.asked).toEqual(["https://files.test/1.0.0.tgz"]);
    expect(c.told).toEqual(["Getting the Python checker (1 MB), once."]);
    expect(c.left()).toEqual(["pyright-1.0.0"]);
  });

  test("one that could not be reached is tried again later, without a word", async () => {
    let away = true, clock = 0;
    const local = fresh(), { bytes, pins } = packed("1.5.0"), told: string[] = [];
    const s = checkersFor({ env: { NAVVIED_LOCAL_DIR: local }, pins, now: () => clock, fetchFn: (async () => { if (away) throw new Error("no network"); return new Response(bytes); }) as unknown as typeof fetch })!, ask = () => s.entry("python", (said) => told.push(said));
    ask(); await s.settled(); away = false;
    clock += 60_000; ask(); await s.settled();
    expect(ask()).toBeUndefined();
    clock += 30 * 60_000; ask(); await s.settled();
    expect(readFileSync(ask()!, "utf8")).toBe("// 1.5.0\n");
    expect(told).toHaveLength(1);
  });

  test("a newer one takes the place of the one before", async () => {
    const local = fresh();
    for (const version of ["1.0.1", "1.0.2"]) { const c = source(local, version); c.ask(); await c.s!.settled(); expect(c.left()).toEqual([`pyright-${version}`]); }
  });

  test("one that is not the pinned file, cannot be reached or is not what it should be is never kept, and nothing is left of it", async () => {
    const wrong = source(fresh(), "2.0.0", { answer: () => new Response("something else") });
    const away = source(fresh(), "2.0.1", { answer: () => { throw new Error("no network"); } });
    const odd = source(fresh(), "2.0.2", { entry: "other.js" });
    for (const c of [wrong, away, odd]) {
      c.ask();
      await c.s!.settled();
      expect(c.ask()).toBeUndefined();
      expect(c.left()).toEqual([]);
      expect(c.noted).toHaveLength(1);
      expect(c.told).toHaveLength(1);
    }
  });

  test("none is fetched when they are switched off", () => {
    expect(source(fresh(), "3.0.0", { off: true }).s).toBeUndefined();
    expect(checkersFor({ env: { NAVVIED_CHECKERS: "off" }, fetchFn: fetch })).toBeUndefined();
  });

  test("the pins are one exact version each, from the registry over https, with a hash and a size", () => {
    for (const p of Object.values(CHECKER_PINS)) {
      expect(p.url).toBe(`https://registry.npmjs.org/${p.called}/-/${p.called}-${p.version}.tgz`);
      expect(p.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(p.size).toBeGreaterThan(1_000_000);
      expect(p.version).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });
});
