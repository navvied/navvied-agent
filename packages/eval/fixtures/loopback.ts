type Listener = ReturnType<typeof Bun.serve>;
type Handler = (req: Request) => Response | Promise<Response>;

export const LOOPBACK_V4 = "127.0.0.1";
export const LOOPBACK_V6 = "::1";
export const PORT_OFFERS = 16;

export interface LocalServer { port: number; stop(): void }

const errorCode = (e: unknown): string => String((e as { code?: unknown }).code ?? "");

function besideOnV6(port: number, fetch: Handler): Listener | "none" | "taken" {
  try { return Bun.serve({ hostname: LOOPBACK_V6, port, fetch }); } catch (e) {
    if (errorCode(e) === "EADDRNOTAVAIL") return "none";
    if (errorCode(e) === "EADDRINUSE") return "taken";
    throw e;
  }
}

export function serveLocalhost(fetch: Handler, offer: () => Listener = () => Bun.serve({ hostname: LOOPBACK_V4, port: 0, fetch })): LocalServer {
  for (let offered = 0; offered < PORT_OFFERS; offered++) {
    const v4 = offer();
    const port = v4.port ?? 0;
    const v6 = besideOnV6(port, fetch);
    if (v6 === "taken") { v4.stop(true); continue; }
    return { port, stop: () => { v4.stop(true); if (v6 !== "none") v6.stop(true); } };
  }
  throw new Error(`no port the system offered on ${LOOPBACK_V4} was free on ${LOOPBACK_V6} as well, after ${PORT_OFFERS} offers`);
}
