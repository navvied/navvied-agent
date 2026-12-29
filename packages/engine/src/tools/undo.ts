import type { Tool } from "../types.ts";

export const UNDO_TOOL = "Undo";
const NAMED_MOST = 20;
const VERB = { revert: "put back", recreate: "made again", remove: "removed" } as const;

export const undo: Tool = {
  name: UNDO_TOOL,
  readOnly: false,
  description: "Put the files back exactly as before the last message that changed them. For a change the person wants gone; never edit it back by hand. Again: one message further back.",
  parameters: { type: "object", properties: {} },
  offeredWhen: ({ undo: can }) => can === true,
  title: () => "Undo the last change",
  async run(a, ctx) {
    const done = ctx.undo?.(a.all === true || a.all === "true");
    if (!done) return "Nothing to undo: no file was changed since the first message that is kept.";
    const lines = done.changes.slice(0, NAMED_MOST).map((c) => `${VERB[c.change]}: ${c.path}`), more = done.changes.length - lines.length;
    const whole = !done.errors.length && !done.merged.length && !done.kept.length && !done.large.length;
    return [whole ? `Undone. The files are as they were before the message "${done.label}".` : `Partly undone, back to before the message "${done.label}".`, ...lines, ...(more > 0 ? [`and ${more} more`] : []), ...done.large.map((p) => `left in place, too large to keep a copy: ${p}`),
      ...done.merged.map((p) => `your work taken out, what was changed there after it is still there: ${p}`),
      ...done.kept.map((p) => `left as it is, changed again after your work, not by you: ${p}`),
      ...(done.kept.length + done.merged.length ? ['Tell the person. Only if they want those back too: Undo with {"all": true}.'] : []), ...done.errors.map((e) => `Error: ${e}`)].join("\n");
  },
};
