const TURN_MS = 25;

export function turns(): () => Promise<void> | undefined {
  let since = performance.now();
  return () => (performance.now() - since > TURN_MS ? new Promise<void>((go) => { setImmediate(go); }).then(() => { since = performance.now(); }) : undefined);
}
