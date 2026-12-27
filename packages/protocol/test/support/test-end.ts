const POLL_MS = 10;
const ABANDONED: Promise<never> = new Promise(() => undefined);

let running = new AbortController();

export function endThisTest(): void {
  running.abort();
  running = new AbortController();
}

const thisTest = (): AbortSignal => running.signal;

const pause = (ms: number, ended: AbortSignal): Promise<void> => new Promise((done) => {
  const timer = setTimeout(finish, ms);
  ended.addEventListener("abort", finish, { once: true });
  function finish(): void { clearTimeout(timer); ended.removeEventListener("abort", finish); done(); }
});

export async function waitUntil(pred: () => boolean, ms: number): Promise<void> {
  const ended = thisTest(), end = Date.now() + ms;
  for (;;) {
    if (ended.aborted) return ABANDONED;
    if (pred()) return;
    if (Date.now() > end) throw new Error("condition not met in time");
    await pause(POLL_MS, ended);
  }
}
