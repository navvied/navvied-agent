import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentProfiles, TeamBook, type AgentRequest } from "@navvied/engine";
import { validateCommand, type EngineEvent, type StoppedBy } from "@navvied/protocol";
import type { AccountComputer } from "../src/account-client.ts";
import { AgentDesk, type Away, type Conversation, type Handed } from "../src/agent-desk.ts";
import { awayAgents } from "../src/away-agents.ts";
import { pageCommand, type PageDeps } from "../src/page-commands.ts";
import { DeskBook } from "../src/desk-book.ts";
import { keepSentFile } from "../src/sent-file.ts";
import { hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const folders: string[] = [];
export const removePlaces = hook("the desk tests remove their folders", () => removeTrees(folders.splice(0)));
export const place = (): string => { const dir = mkdtempSync(join(tmpdir(), "navvied-orders-")); folders.push(dir); return dir; };
const never = (_what: string, error: unknown): void => { throw error; };

interface Mind { reading: string[]; helpers: string[] }

export class Computer {
  readonly dir: string;
  readonly desk: AgentDesk;
  readonly teams: TeamBook;
  readonly conversations: Conversation[];
  readonly handed: (Handed & { to: string })[] = [];
  readonly toPerson: string[] = [];
  readonly cancelled: { name: string; by: StoppedBy }[] = [];
  readonly unsent: string[] = [];
  readonly clock = { at: 1_000_000 };
  readonly #minds = new Map<string, Mind>();
  readonly #waiting = new Map<string, string[]>();
  other: Computer | undefined;
  reachable = true;
  refuses: string | undefined;

  constructor(readonly name: string, people: readonly string[], dir = place()) {
    this.dir = dir;
    this.teams = new TeamBook(join(dir, "teams"));
    this.conversations = people.map((title) => ({ id: this.idOf(title), title }));
    this.desk = new AgentDesk({
      profiles: new AgentProfiles(join(dir, "agents")), teams: this.teams, conversations: () => this.conversations, say: () => undefined, noted: never, stateRetryMs: [], now: () => this.clock.at,
      book: new DeskBook(join(dir, "under-way.json"), never), away: this.#away(), keepFile: (agent, name, data) => keepSentFile(join(dir, "files", agent), name, data),
      host: { start: (a) => this.#runs(a.name), toPerson: (text) => { this.toPerson.push(text); }, attached: (id) => { const name = this.conversations.find((c) => c.id === id)?.title; return name && this.#minds.has(name) ? this.#runs(name) : undefined; } },
    });
  }

  idOf(name: string): string { return `${this.name}-${name.toLowerCase()}`; }

  #runs(name: string) {
    return {
      prompt: (m: Handed): void => {
        this.handed.push({ ...m, to: name });
        const mind = this.#minds.get(name);
        if (mind) { this.#waiting.set(name, [...this.#waiting.get(name) ?? [], m.qid]); return; }
        this.#minds.set(name, { reading: [m.qid], helpers: this.#helpers.get(name) ?? [] });
        this.desk.turnTook(this.idOf(name), [m.qid]);
      },
      stop: (cancel: boolean): void => { if (cancel) this.#minds.delete(name); },
      busy: (): boolean => this.#minds.has(name),
      cancel: (by: StoppedBy): void => { this.cancelled.push({ name, by }); },
      unsend: (qid: string): void => { this.unsent.push(qid); this.#waiting.set(name, (this.#waiting.get(name) ?? []).filter((q) => q !== qid)); },
      helpers: (): readonly string[] => this.#helpers.get(name) ?? [],
      commands: (): number => this.commands.get(name) ?? 0,
    };
  }

  readonly commands = new Map<string, number>();
  readonly #helpers = new Map<string, string[]>();
  helpersOf(name: string, ids: string[]): void { this.#helpers.set(name, ids); }

  personWrites(name: string): void {
    if (!this.#minds.has(name)) this.#minds.set(name, { reading: [], helpers: [] });
    this.desk.personWrote(this.idOf(name));
    this.desk.turnChanged(this.idOf(name), false);
    this.step(name);
  }

  step(name: string): void {
    const waiting = this.#waiting.get(name) ?? [];
    this.#waiting.delete(name);
    if (waiting.length) this.desk.turnTook(this.idOf(name), waiting);
  }

  end(name: string, text: string, how: { failed?: string; stopped?: boolean } = {}): void {
    const id = this.idOf(name), waiting = this.#waiting.get(name) ?? [];
    if (how.stopped) { this.#waiting.delete(name); if (waiting.length) this.desk.leftUnread(id, waiting); this.desk.turnStopped(id); }
    if (!this.#waiting.get(name)?.length) this.#minds.delete(name);
    this.desk.turnEnded(id, text, how.failed, how.stopped === true);
    this.desk.turnChanged(id, true);
    if (how.stopped || !waiting.length) return;
    this.#minds.set(name, { reading: waiting, helpers: [] });
    this.#waiting.delete(name);
    this.desk.turnTook(id, waiting);
  }

  act(name: string, r: AgentRequest): string { const said = this.desk.controlFor({ id: this.idOf(name), person: false }).act(r); if (typeof said !== "string") throw new Error("this goes to another computer"); return said; }
  async actAway(name: string, r: AgentRequest): Promise<string> { return this.desk.controlFor({ id: this.idOf(name), person: false }).act(r); }
  message(from: string, to: string, text: string): string { return this.act(from, { action: "message", to, text }); }
  texts(name: string): string[] { return this.handed.filter((h) => h.to === name).map((h) => /^<agent-message from="[^"]*" kind="[^"]*"[^>]*>\n([\s\S]*)\n<\/agent-message>$/.exec(h.text)?.[1] ?? h.text); }
  kinds(name: string): string[] { return this.handed.filter((h) => h.to === name).map((h) => /kind="([^"]*)"/.exec(h.text)![1]!); }
  isAtWork(name: string): boolean { return this.#minds.has(name); }

  #away(): Away {
    return awayAgents({
      computers: async () => (this.other ? [this, this.other] : [this]).map((c) => ({ id: c.name, name: c.name }) as AccountComputer),
      here: () => this.name,
      talk: async (_computer, send, until) => {
        const there = this.other;
        if (!there?.reachable || !this.reachable) return { ok: false, msg: "unreachable" };
        for (const event of there.refuses && (send[0] as { cmd: string }).cmd === "agent.remote" ? [{ ev: "error", msg: there.refuses }] : await there.#answers(JSON.parse(JSON.stringify(send[0])), this.name)) {
          const over = until(event as unknown as Record<string, unknown>);
          if (over) return over;
        }
        return { ok: false, msg: "unreachable" };
      },
    });
  }

  async #answers(raw: unknown, from: string): Promise<EngineEvent[]> {
    const cmd = validateCommand(raw);
    if (!cmd.ok) return [{ ev: "error", msg: cmd.error }];
    const got = await pageCommand(cmd.value, { env: {}, agents: { teams: this.teams, desk: this.desk, computer: from } } as unknown as PageDeps);
    return got ? [...got.reply, ...got.say] : [];
  }
}

export const settled = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)); };
export const pair = (here: readonly string[], there: readonly string[]): [Computer, Computer] => {
  const a = new Computer("Desk", here), b = new Computer("Lap", there);
  a.other = b;
  b.other = a;
  return [a, b];
};
