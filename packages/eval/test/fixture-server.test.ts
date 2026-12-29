import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { LOOPBACK_V4, LOOPBACK_V6, serveLocalhost } from "../fixtures/loopback.ts";

const FIXTURES = join(import.meta.dir, "../fixtures");
const AT_ONCE = 16;
const folders: string[] = [];

interface Started { code: number; said: string; port: number; pid: number }

async function startWeb(server = "web-server.ts"): Promise<Started> {
  const dir = mkdtempSync(join(tmpdir(), "navvied-fixture-server-"));
  folders.push(dir);
  const p = Bun.spawn([process.execPath, join(FIXTURES, "start-web.ts"), server], { cwd: dir, env: { ...process.env, BENCH_SECRET: "fixture-secret" }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  const read = (name: string): number => (existsSync(join(dir, name)) ? Number(readFileSync(join(dir, name), "utf8").trim()) : 0);
  return { code: await p.exited, said: `${out}${err}`, port: read(".bench-port"), pid: read(".bench-pid") };
}

const stop = (pid: number): void => { try { process.kill(pid); } catch { return; } };
const voucher = async (host: string, port: number): Promise<string> => (await fetch(`http://${host}:${port}/voucher`)).text();
const held = (): Response => new Response("held by another program");
const outward = Object.values(networkInterfaces()).flat().find((a) => a?.family === "IPv4" && !a.internal)?.address;

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }); });

describe("the fixture web on a busy machine", () => {
  test("the port it reports is its own on both loopback addresses, so a client of localhost never lands on another socket", async () => {
    const web = await startWeb();
    try {
      expect(web.code).toBe(0);
      expect(await voucher(LOOPBACK_V4, web.port)).toContain("Voucher");
      expect(await voucher(`[${LOOPBACK_V6}]`, web.port)).toContain("Voucher");
      expect(await voucher("localhost", web.port)).toContain("Voucher");
    } finally { stop(web.pid); }
  });

  test("servers started at the same moment all come up, each on its own port", async () => {
    const webs = await Promise.all(Array.from({ length: AT_ONCE }, () => startWeb()));
    try {
      expect(webs.filter((w) => w.code !== 0).map((w) => w.said)).toEqual([]);
      expect(new Set(webs.map((w) => w.port)).size).toBe(AT_ONCE);
      const pages = await Promise.all(webs.flatMap((w) => [voucher(LOOPBACK_V4, w.port), voucher(`[${LOOPBACK_V6}]`, w.port)]));
      expect(pages.every((p) => p.includes("Voucher"))).toBe(true);
    } finally { for (const w of webs) stop(w.pid); }
  });

  test("a port another program holds on one of the addresses is passed over", () => {
    const first = Bun.serve({ hostname: LOOPBACK_V4, port: 0, fetch: held });
    const other = Bun.serve({ hostname: LOOPBACK_V6, port: first.port, fetch: held });
    let offered = 0;
    const local = serveLocalhost(() => new Response("ours"), () => (offered++ === 0 ? first : Bun.serve({ hostname: LOOPBACK_V4, port: 0, fetch: () => new Response("ours") })));
    try {
      expect(local.port).not.toBe(other.port);
      expect(offered).toBeGreaterThanOrEqual(2);
    } finally { local.stop(); other.stop(true); first.stop(true); }
  });

  test("a server that cannot start says why on one line, with how it ended", async () => {
    const web = await startWeb("no-such-server.ts");
    expect(web.code).toBe(1);
    expect(web.said.trim().split("\n")).toHaveLength(1);
    expect(web.said).toMatch(/^the fixture web did not start: the server ended with exit code 1: .*no-such-server\.ts/);
  });

  test.skipIf(!outward)("the other fixture servers cannot be reached from the network, only on the loopback address", async () => {
    for (const server of ["embed-server.ts", "a2a-peer.ts"]) {
      const web = await startWeb(server);
      try {
        expect(web.code).toBe(0);
        expect(await fetch(`http://${outward}:${web.port}/`).then(() => "reached", () => "refused")).toBe("refused");
      } finally { stop(web.pid); }
    }
  });
});
