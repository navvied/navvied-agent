import type { Clock } from "../src/timer.ts";

interface Due { at: number; ms: number; fire: () => void }

export function handClock(start = 0) {
  let at = start, made = 0;
  const armed = new Map<number, Due>();
  const clock: Clock = {
    now: () => at,
    set: (fire, ms) => { armed.set(++made, { at: at + ms, ms, fire }); return made; },
    clear: (handle) => { armed.delete(handle as number); },
  };
  const earliest = (): [number, Due] | undefined => [...armed].reduce<[number, Due] | undefined>((first, entry) => (!first || entry[1].at < first[1].at ? entry : first), undefined);
  const fire = ([handle, due]: [number, Due]): void => { armed.delete(handle); at = due.at; due.fire(); };
  return {
    clock,
    handles: (ms: number): number[] => [...armed].filter(([, due]) => due.ms === ms).map(([handle]) => handle),
    nextIn: (): number | undefined => { const next = earliest(); return next && next[1].at - at; },
    advance(ms: number): void {
      const end = at + ms;
      for (let next = earliest(); next && next[1].at <= end; next = earliest()) fire(next);
      at = end;
    },
    runNext(): number {
      const next = earliest();
      if (!next) throw new Error("no timer is armed");
      fire(next);
      return next[1].ms;
    },
  };
}
