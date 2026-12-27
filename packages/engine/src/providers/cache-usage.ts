import type { TokenUsage } from "../types.ts";

type CacheCounts = Pick<TokenUsage, "cacheRead" | "cacheWrite">;

const reported = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

export const cacheCounts = (read: unknown, write?: unknown): CacheCounts => ({ ...(reported(read) ? { cacheRead: read } : {}), ...(reported(write) ? { cacheWrite: write } : {}) });
