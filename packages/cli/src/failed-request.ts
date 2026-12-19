import { randomBytes } from "node:crypto";

export type Report = (line: string) => void;

const REFERENCE_BYTES = 4;

export function reportedFailure(failure: unknown, what: string, report: Report): string {
  const reference = randomBytes(REFERENCE_BYTES).toString("hex");
  report(`error ${reference}: ${what}: ${failure instanceof Error ? failure.stack ?? failure.message : String(failure)}\n`);
  return reference;
}

export function failedRequest(failure: unknown, request: Request, report: Report): Response {
  const reference = reportedFailure(failure, `${request.method} ${new URL(request.url).pathname} could not be answered`, report);
  return new Response(`something went wrong (reference ${reference})\n`, { status: 500, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}
