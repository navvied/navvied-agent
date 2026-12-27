import { compareSkill, heldFromComparing } from "../change-compare.ts";
import type { Tool } from "../types.ts";
import { str } from "./util.ts";
import type { Edit } from "../skill-book.ts";

const SCOPES = ["project", "user"];

export const skillManage: Tool = {
  name: "SkillManage",
  readOnly: false,
  offeredWhen: ({ small, chat, skillBook }) => !small && chat !== true && skillBook === true,
  description: "Keep what you learned about a kind of task as a skill. create: content is SKILL.md with name and description in front matter; patch replaces old with new. Not for one-off notes.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "view", "create", "patch", "delete"] },
      name: { type: "string" },
      content: { type: "string", description: "create: file text" },
      old: { type: "string", description: "patch: exact text" },
      new: { type: "string", description: "patch: replacement" },
      file: { type: "string", description: "file beside SKILL.md" },
      scope: { type: "string", enum: SCOPES, description: "create: default project" },
    },
    required: ["action"],
  },
  fixArgs: (a) => ({ ...a, action: a.action ?? a.op ?? a.operation, content: a.content ?? a.text ?? a.body, new: a.new ?? a.replacement ?? a.new_string, old: a.old ?? a.old_string }),
  title: (a) => `${str(a.action) || "Manage"} skill ${str(a.name)}`.trim(),
  async run(a, ctx) {
    const book = ctx.skillBook;
    if (!book) return "Error: skills cannot be changed here.";
    const known = (ctx.skills?.() ?? []).filter((s) => s.trusted);
    const action = str(a.action), name = str(a.name).trim();
    if (!["list", "view", "create", "patch", "delete"].includes(action)) return 'Error: action is one of list, view, create, patch, delete. Example: {"action":"list"}';
    if (action === "list") return known.length ? known.map((s) => `- ${s.name} (${s.source}): ${s.description.slice(0, 100)}`).join("\n") : "There are no skills yet.";
    if (!name) return `Error: give the skill's name (name). ${book.known(known)}`;
    if (action === "view") {
      const found = known.find((s) => s.name === name);
      return found ? book.view(found, str(a.file) || undefined) : `Error: there is no skill "${name}". ${book.known(known)}`;
    }
    const stage = (ctx.skillApproval?.() ?? "auto") === "ask" || ctx.untrusted === true;
    const file = str(a.file) || undefined;
    const edit: Edit = action === "create" ? { action, name, scope: a.scope === "user" ? "user" : "project", text: str(a.content), ...(file ? { file } : {}) }
      : action === "patch" ? { action, name, old: str(a.old), replace: str(a.new), ...(file ? { file } : {}) }
      : { action: "delete", name };
    const compare = ctx.untrusted === true ? undefined : ctx.compare;
    const said = book.edit(edit, "agent", true, known);
    if (!said.startsWith("Staged")) return said;
    const change = book.staged().filter((c) => c.name === name).at(-1);
    const held = heldFromComparing(compare, ctx.compareHeld, { kind: "skill", before: change?.before ?? {}, after: change?.after ?? {} });
    return compare && !held ? compareSkill(book, name, said, stage, compare, ctx.signal) : stage ? said : `${said} ${held}`;
  },
};
