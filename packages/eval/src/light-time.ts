import { percentile } from "./weigh.ts";

export const API_P95_TARGET_MS = 200;
export const READY_WAIT_MS = 30_000;
const POLL_MS = 50;

export interface PathTimes { path: string; rounds: number; p50: number; p95: number; slowest: number }

export const timesOf = (path: string, times: readonly number[]): PathTimes => ({ path, rounds: times.length, p50: percentile(times, 50), p95: percentile(times, 95), slowest: Math.max(...times) });

export async function timed(path: string, rounds: number, once: () => Promise<unknown>): Promise<PathTimes> {
  await once();
  const times: number[] = [];
  for (let i = 0; i < rounds; i++) { const started = performance.now(); await once(); times.push(performance.now() - started); }
  return timesOf(path, times);
}

export const until = async <T>(what: string, ms: number, probe: () => T | undefined): Promise<T> => {
  const deadline = Date.now() + ms;
  for (;;) {
    const got = probe();
    if (got !== undefined) return got;
    if (Date.now() > deadline) throw new Error(`${what} did not happen within ${ms} ms`);
    await Bun.sleep(POLL_MS);
  }
};

export function seeded(what: string, items: unknown, wanted: number): void {
  const got = typeof items === "number" ? items : Array.isArray(items) ? items.length : 0;
  if (got < wanted) throw new Error(`${what}: ${got} were there after seeding, ${wanted} were wanted`);
}

export const timesTable = (rows: readonly PathTimes[], target = API_P95_TARGET_MS): string => [
  `| path | rounds | p50 | p95 | slowest | p95 within ${target} ms |`, "|---|---|---|---|---|---|",
  ...rows.map((r) => `| ${r.path} | ${r.rounds} | ${r.p50.toFixed(1)} ms | ${r.p95.toFixed(1)} ms | ${r.slowest.toFixed(1)} ms | ${r.p95 <= target ? "yes" : "NO"} |`),
].join("\n");

export const slopePerHour = (points: readonly { hours: number; value: number }[]): number => {
  const n = points.length;
  if (n < 2) return 0;
  const mx = points.reduce((s, p) => s + p.hours, 0) / n, my = points.reduce((s, p) => s + p.value, 0) / n;
  const den = points.reduce((s, p) => s + (p.hours - mx) ** 2, 0);
  return den ? points.reduce((s, p) => s + (p.hours - mx) * (p.value - my), 0) / den : 0;
};

