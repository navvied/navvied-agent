export interface Fault { file: string; line: number; text: string }
export interface Place { file: string; line: number; name: string; kind: string }

export interface CodeServer {
  readonly alive: boolean;
  faultsBy(file: string, before: string, after: string, near: readonly string[]): Promise<Fault[]>;
  named(name: string): Promise<Place[]>;
  uses(place: Place): Promise<Place[]>;
  inside(file: string): Promise<Place[]>;
  close(): void;
}

const keyOf = (f: Fault): string => `${f.file}\n${f.text}`;

export function broughtBy(before: readonly Fault[], after: readonly Fault[]): Fault[] {
  const had = new Map<string, number>();
  for (const f of before) had.set(keyOf(f), (had.get(keyOf(f)) ?? 0) + 1);
  return after.filter((f) => { const n = had.get(keyOf(f)) ?? 0; if (n) had.set(keyOf(f), n - 1); return !n; });
}
