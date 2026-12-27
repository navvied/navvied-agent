import { netFault } from "../providers/net.ts";

export type Unreached = "tls" | "timeout" | "network";

export function whyUnreachedElseThrow(e: unknown): Unreached {
  if (e instanceof Error && e.name === "TimeoutError") return "timeout";
  const fault = netFault(e);
  if (fault === undefined) throw e;
  return fault === "tls" ? "tls" : "network";
}

export function unreachedSentence(why: Unreached, site: string): string {
  if (why === "tls") return `${site} could not be reached safely from this network: its certificate is not the site's own, which usually means the network blocks it.`;
  return why === "timeout" ? `${site} did not answer in time.` : `${site} could not be reached from this network.`;
}
