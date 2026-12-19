const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function requestIdOf(line: string): string | undefined {
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { return undefined; }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const req = (parsed as Record<string, unknown>).req;
  return typeof req === "string" && REQUEST_ID.test(req) ? req : undefined;
}

export const withRequestId = (line: string, req: string): string => JSON.stringify({ ...(JSON.parse(line) as object), req });
