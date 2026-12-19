const ABSOLUTE_PLACE = /^(\/|\\\\|[A-Za-z]:[\\/])/;
const PLACE_FIELD = "path";
const LIST_OF_PLACES = "files";
const SAID_IN_THE_CONVERSATION = "input";

export function leaveOutPlaces(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  let changed = false;
  for (const [field, held] of Object.entries(value)) {
    if (field === PLACE_FIELD && typeof held === "string" && ABSOLUTE_PLACE.test(held)) {
      delete (value as Record<string, unknown>)[field];
      changed = true;
    } else if (field === LIST_OF_PLACES && Array.isArray(held)) {
      const stripped = leaveOutPlaces(held);
      if (stripped) { delete (value as Record<string, unknown>)[field]; changed = true; }
    } else if (field !== SAID_IN_THE_CONVERSATION) changed = leaveOutPlaces(held) || changed;
  }
  return changed;
}
