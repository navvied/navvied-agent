const MINUTE = 60, HOUR = 60 * MINUTE, DAY = 24 * HOUR, IN_SECONDS_UNTIL = 2 * MINUTE;

export const waitWords = (seconds: number): string => {
  if (seconds < IN_SECONDS_UNTIL) return `${seconds} s`;
  const minutes = Math.ceil(seconds / MINUTE) * MINUTE, days = Math.floor(minutes / DAY), hours = Math.floor((minutes % DAY) / HOUR), left = (minutes % HOUR) / MINUTE;
  return [[days, "d"], [hours, "h"], [days ? 0 : left, "min"]].flatMap(([n, unit]) => (n ? `${n} ${unit}` : [])).join(" ");
};

export const retryLine = (e: { reason: string; attempt: number; of: number; inSeconds: number }): string =>
  `${e.reason.charAt(0).toUpperCase()}${e.reason.slice(1)}. Trying again in ${waitWords(e.inSeconds)}${e.of > 1 ? ` (try ${e.attempt} of ${e.of})` : ""}.`;
