import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AgentProfiles } from "../../engine/src/named-agents.ts";

const profiles = new AgentProfiles(join(process.cwd(), ".config", "navvied", "agents"));
const waiting = (name: string) => { const id = profiles.ids().find((i) => profiles.profile(i)?.name.toLowerCase() === name.toLowerCase()); return id ? profiles.inbox(id) : []; };
const says = (text: string, ...words: RegExp[]): boolean => words.every((w) => w.test(text));
let ok = false;
switch (process.argv[2]) {
  case "one": { const m = waiting("Mia"); ok = m.length === 1 && says(m[0]!.text, /login/i, /friday/i) && waiting("Rio").length === 0; break; }
  case "team": { const rio = waiting("Rio"), mia = waiting("Mia"); ok = [rio, mia].every((m) => m.length === 1 && says(m[0]!.text, /\b5\b|five|17/i)) && waiting("Ken").length === 0; break; }
  case "leader": ok = existsSync("ANSWER.txt") && readFileSync("ANSWER.txt", "utf8").trim() === "Rio"; break;
  case "assign": { const m = waiting("Mia"); ok = m.length === 1 && says(m[0]!.text, /readme/i, /typo/i); break; }
  case "notes": { const m = waiting("Ken"); ok = m.length === 1 && says(m[0]!.text, /2\.1/, /note/i) && waiting("Rio").length + waiting("Mia").length === 0; break; }
}
process.exit(ok ? 0 : 1);
