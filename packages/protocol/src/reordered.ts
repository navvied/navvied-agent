export function reordered<T>(items: readonly T[], ids: readonly string[], idOf: (item: T) => string | undefined): T[] {
  const places = new Map<string, number>();
  items.forEach((item, at) => { const id = idOf(item); if (id !== undefined) places.set(id, at); });
  const from = [...new Set(ids)].flatMap((id) => places.get(id) ?? []), to = from.toSorted((a, b) => a - b);
  const order = [...items];
  to.forEach((at, i) => { order[at] = items[from[i]!]!; });
  return order;
}
