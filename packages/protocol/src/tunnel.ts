export interface Tunnel {
  message(data: string | Buffer): void;
  close(): void;
}

export interface TunnelTarget { target: string; headers: Record<string, string> }
export interface TunnelPage { send(data: string | Buffer): void; close(code?: number, reason?: string): void; unreachable?: () => void }

export const RESTARTING_CODE = 1012;
export const UNREACHABLE_CODE = 1011;
const NO_CODE_GIVEN = new Set([1005, 1006]);

export function tunnel(target: TunnelTarget, page: TunnelPage): Tunnel {
  const upstream = new WebSocket(target.target, { headers: target.headers } as never);
  const waiting: (string | Buffer)[] = [];
  let ended = false, opened = false;
  const failed = (code: number, reason: string): void => {
    if (ended) return;
    ended = true;
    if (!opened && page.unreachable) page.unreachable(); else page.close(code, reason);
  };
  upstream.onopen = () => { opened = true; for (const m of waiting.splice(0)) upstream.send(m); };
  upstream.onmessage = (m) => { if (!ended) page.send(typeof m.data === "string" ? m.data : Buffer.from(m.data as ArrayBuffer)); };
  upstream.onclose = (e) => failed(NO_CODE_GIVEN.has(e.code) ? UNREACHABLE_CODE : e.code, e.reason);
  upstream.onerror = () => failed(UNREACHABLE_CODE, "The server could not be reached.");
  return {
    message(data) { if (upstream.readyState === WebSocket.OPEN) upstream.send(data); else if (upstream.readyState === WebSocket.CONNECTING) waiting.push(data); },
    close() { ended = true; if (upstream.readyState <= WebSocket.OPEN) upstream.close(); },
  };
}
