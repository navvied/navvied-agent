export const retryLine = (e: { reason: string; attempt: number; of: number; inSeconds: number }): string =>
  `${e.reason.charAt(0).toUpperCase()}${e.reason.slice(1)}. Trying again in ${e.inSeconds} s (try ${e.attempt} of ${e.of}).`;
