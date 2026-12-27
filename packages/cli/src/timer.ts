export interface Timer {
  set(fire: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const REAL_TIMER: Timer = {
  set: (fire, ms) => {
    const handle = setTimeout(fire, ms);
    handle.unref?.();
    return handle;
  },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface Clock extends Timer {
  now(): number;
}

export const REAL_CLOCK: Clock = { ...REAL_TIMER, now: () => Date.now() };
