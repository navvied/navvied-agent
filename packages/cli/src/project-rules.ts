import { join } from "node:path";
import { isRule, isSaved, isText, listOf, optional, readState, shaped, type Check, type RuleSet } from "@navvied/engine";

const isRuleText: Check = (value): value is string => isText(value) && isRule(value);
const rules = listOf(isRuleText);
const holdsRules = (value: unknown): boolean => isSaved(value)
  && Object.keys(value).every((name) => name === "allow" || name === "ask" || name === "deny")
  && shaped({ allow: optional(rules), ask: optional(rules), deny: optional(rules) })(value);

export function rulesOf(own: RuleSet | undefined, cwd: string): RuleSet {
  const project = readState<{ allow?: string[]; ask?: string[]; deny?: string[] }>(join(cwd, ".navvied", "permissions.json"), holdsRules);
  const trimmed = (list: string[] | undefined): string[] => (list ?? []).map((r) => r.trim());
  return { allow: own?.allow ?? [], ask: [...trimmed(own?.ask), ...trimmed(project?.ask)], deny: [...trimmed(own?.deny), ...trimmed(project?.deny)] };
}
