import type { PairFollow } from "./pairing.ts";

const encoder = new TextEncoder();

export function pairStream(follow: PairFollow, gone: AbortSignal, headers: Record<string, string>): Response {
  let open = true;
  let stop = (): void => {};
  const leave = (): void => {
    open = false;
    stop();
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      gone.addEventListener("abort", leave, { once: true });
      stop = follow({
        write(line) {
          if (!open || gone.aborted) return false;
          controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
          return true;
        },
        close() {
          if (!open) return;
          open = false;
          controller.close();
        },
      });
    },
    cancel: leave,
  });
  return new Response(body, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store", ...headers } });
}
