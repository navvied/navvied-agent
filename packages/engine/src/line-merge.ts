interface Hunk { from: number; to: number; lines: string[] }

const STEPS_MAX = 1_500;
export const MERGE_BYTES_MAX = 2_000_000;

const linesOf = (text: string): string[] => text.split(/(?<=\n)/).filter((line) => line !== "");

function path(a: readonly string[], b: readonly string[]): Int32Array[] | undefined {
  const trace: Int32Array[] = [];
  let reach = new Int32Array([0, 0, 0]);
  for (let d = 0; d <= Math.min(STEPS_MAX, a.length + b.length); d++) {
    const next = new Int32Array(2 * d + 3);
    for (let k = -d; k <= d; k += 2) {
      const at = (diagonal: number): number => reach[diagonal + d]!;
      let x = d === 0 ? 0 : k === -d || (k !== d && at(k - 1) < at(k + 1)) ? at(k + 1) : at(k - 1) + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
      next[k + d + 1] = x;
      if (x >= a.length && x - k >= b.length) { trace.push(next); return trace; }
    }
    trace.push(next);
    reach = next;
  }
  return undefined;
}

function hunksBetween(a: readonly string[], b: readonly string[]): Hunk[] | undefined {
  let head = 0, tail = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const was = a.slice(head, a.length - tail), is = b.slice(head, b.length - tail), trace = path(was, is);
  if (!trace) return undefined;
  const hunks: Hunk[] = [];
  let x = was.length, y = is.length;
  for (let d = trace.length - 1; d > 0; d--) {
    const before = trace[d - 1]!, k = x - y, at = (diagonal: number): number => before[diagonal + d]!;
    const added = k === -d || (k !== d && at(k - 1) < at(k + 1)), from = added ? k + 1 : k - 1, px = at(from), py = px - from;
    const start = head + px, end = head + (added ? px : px + 1), lines = added ? [is[py]!] : [], newest = hunks[0];
    if (newest && newest.from === end) { newest.from = start; newest.lines.unshift(...lines); }
    else hunks.unshift({ from: start, to: end, lines });
    x = px; y = py;
  }
  return hunks;
}

const touch = (a: Hunk, b: Hunk): boolean => a.from <= b.to && b.from <= a.to;
const same = (a: Hunk, b: Hunk): boolean => a.from === b.from && a.to === b.to && a.lines.length === b.lines.length && a.lines.every((line, i) => line === b.lines[i]);

function endingOf(text: string): "\n" | "\r\n" | undefined {
  const all = text.split("\n").length - 1, windows = text.split("\r\n").length - 1;
  return windows === 0 ? "\n" : windows === all ? "\r\n" : undefined;
}

export function takeBack(current: string, after: string, before: string): string | undefined {
  const ending = endingOf(current);
  if (!ending) return undefined;
  const [now, base, target] = [current, after, before].map((text) => linesOf(text.replaceAll("\r\n", "\n"))) as [string[], string[], string[]];
  const theirs = hunksBetween(base, now), back = hunksBetween(base, target);
  if (!theirs || !back) return undefined;
  const ours = back.filter((hunk) => !theirs.some((other) => same(hunk, other)));
  if (ours.some((hunk) => theirs.some((other) => touch(hunk, other)))) return undefined;
  const merged: string[] = [];
  let at = 0;
  for (const hunk of [...theirs, ...ours].sort((a, b) => a.from - b.from)) {
    merged.push(...base.slice(at, hunk.from), ...hunk.lines);
    at = hunk.to;
  }
  const text = [...merged, ...base.slice(at)].join("");
  return ending === "\n" ? text : text.replaceAll("\n", ending);
}
