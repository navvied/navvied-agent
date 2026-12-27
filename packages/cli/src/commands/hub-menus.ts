import { EXPORT_FORMATS, EXPORT_WORDS, importedSaid, type EngineEvent, type ExportFormat, type SessionInfo } from "@navvied/protocol";
import { savedExport } from "../export-file.ts";
import type { IO } from "../io.ts";
import { paint } from "../render.ts";
import { HubLink, type ToHub } from "../providers/link.ts";
import { Kit } from "../providers/kit.ts";
import { providersScreen } from "../providers/index.ts";
import { agentsScreen } from "../agents-screen.ts";
import { memoryHubRows } from "../memory-screen.ts";
import { pluginsScreen, trustProjectFirst } from "../plugins-screen.ts";
import { scheduleScreen } from "../schedule-screen.ts";
import { toolsScreen } from "../tools-screen.ts";

type Say = (text: string) => void;
type Row = { label: string; hint?: string };

const TYPED_FORMATS: Readonly<Record<string, ExportFormat>> = { markdown: "markdown", md: "markdown", json: "json" };

export interface MenuContext {
  io: IO;
  toHub: ToHub;
  replied: (e: EngineEvent) => void;
  say: Say;
  marker: () => void;
  busy: () => boolean;
  computers: () => Promise<{ id: string; name: string }[]>;
  refresh?: () => void;
  switching: (handover: boolean) => void;
}

const ago = (ms: number): string => { const m = Math.max(0, Math.round((Date.now() - ms) / 60_000)); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const bytes = (n: number): string => (n < 1024 ? `${n} B` : n < 1_048_576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1_048_576).toFixed(1)} MB`);

export function hubMenus(c: MenuContext) {
  const { io } = c;
  const link = new HubLink(c.toHub, c.replied, undefined, "to the request");
  const choose = async (title: string, heading: string, rows: Row[]): Promise<number | undefined> => {
    if (!io.choose) { c.say(`${heading}\n${rows.map((r, i) => `${i + 1}. ${r.label}${r.hint ? `  ${r.hint}` : ""}`).join("\n")}`); return undefined; }
    const answer = await io.choose(title, rows, 0, { heading: [paint(io.color, "cyan", paint(io.color, "bold", heading)), paint(io.color, "dim", "Pick with ↑ ↓ and Enter. Esc goes back.")] });
    return typeof answer === "number" ? answer : undefined;
  };
  const dim = (t: string): string => paint(io.color, "dim", t);

  let caps: { folders?: { id: string; name: string; path?: string; current?: true }[] } = {};
  let cloudWaiting = 0;

  const conversations = async (items: readonly SessionInfo[]): Promise<void> => {
    if (!items.length) { c.say("There are no earlier conversations yet."); c.marker(); return; }
    const mark = (s: SessionInfo): string => [s.pinned ? "★" : "", s.unread ? "●" : "", s.done ? "✓" : "", s.where === "cloud" ? "cloud" : ""].filter(Boolean).join(" ");
    const rows = items.map((s) => ({ label: `${mark(s) ? `${mark(s)}  ` : ""}${s.title}`, hint: `${ago(s.updated)}${s.project ? `, ${s.project}` : ""}${s.imported ? `, from ${s.imported}` : ""}` }));
    const picked = await choose("Which conversation?", "Earlier conversations", rows);
    const s = picked === undefined ? undefined : items[picked];
    if (!s) { c.marker(); return; }
    await rowActions(s);
  };

  const rowActions = async (s: SessionInfo): Promise<void> => {
    const cloud = s.where === "cloud";
    const actions: { label: string; hint?: string; run: () => void | Promise<void> }[] = cloud
      ? [
        { label: "Bring to this computer", hint: "it leaves the cloud", run: () => link.send({ cmd: "move", id: s.id, to: "this" }) },
        { label: "Copy to this computer", hint: "it stays in the cloud", run: () => link.send({ cmd: "copy", id: s.id, to: "this" }) },
        { label: "Open it here to read", run: () => link.send({ cmd: "load", id: s.id }) },
        { label: "Delete", run: () => link.send({ cmd: "remove", id: s.id }) },
      ]
      : [
        { label: "Open it and keep going", run: () => link.send({ cmd: "load", id: s.id }) },
        { label: s.pinned ? "Unpin" : "Pin to the top", run: () => link.send({ cmd: "pin", id: s.id, pinned: !s.pinned }) },
        { label: "Rename", run: async () => { const t = await io.text?.("New name", s.title); if (typeof t === "string" && t.trim()) link.send({ cmd: "rename", id: s.id, title: t.trim() }); } },
        { label: s.unread ? "Mark as read" : "Mark as unread", run: () => link.send({ cmd: "mark", id: s.id, read: !!s.unread }) },
        { label: s.done ? "Mark as not done" : "Mark as done", run: () => link.send({ cmd: "mark", id: s.id, done: !s.done }) },
        { label: "Fork", hint: "a copy to go another way with", run: () => link.ask("forked", { cmd: "fork", id: s.id }, (e) => { if (e.ok && e.newId) link.send({ cmd: "load", id: e.newId }); else c.say(e.msg ?? "It could not be forked."); }) },
        { label: s.archived ? "Bring back from the archive" : "Archive", run: () => link.send({ cmd: "archive", id: s.id, archived: !s.archived }) },
        { label: "Move to another computer…", hint: "copy keeps it here too", run: () => moveToComputer(s) },
        { label: "Delete", run: () => link.send({ cmd: "remove", id: s.id }) },
        ...(s.running ? [{ label: "Stop", run: () => link.send({ cmd: "agent.stop", id: s.id }) }] : []),
      ];
    const picked = await choose(s.title, s.title, actions.map(({ label, hint }) => ({ label, ...(hint ? { hint } : {}) })));
    const action = picked === undefined ? undefined : actions[picked];
    if (!action) { c.marker(); return; }
    if (action.label === "Delete" && io.choose) {
      const sure = await io.choose("Delete this conversation for good?", [{ label: "No, keep it" }, { label: "Yes, delete it" }], 0, { heading: [paint(io.color, "yellow", paint(io.color, "bold", "Delete this conversation?")), dim(s.title)] });
      if (sure !== 1) { c.marker(); return; }
    }
    await action.run();
    if (action.label !== "Open it and keep going" && action.label !== "Open it here to read") c.marker();
  };

  const moveToComputer = async (s: SessionInfo): Promise<void> => {
    const others = await c.computers().catch(() => []);
    if (!others.length) { c.say("There is no other computer on your account. Sign in on this computer (/login) and on the other one, then try again."); return; }
    const picked = await choose("Which computer?", "Send it to", others.map((o) => ({ label: o.name })));
    const to = picked === undefined ? undefined : others[picked];
    if (!to) return;
    const how = await choose("Move or copy?", `${s.title}`, [{ label: "Move", hint: "it leaves this computer once the other has it" }, { label: "Copy", hint: "it stays here too" }]);
    if (how === undefined) return;
    c.say(dim(`Sending to ${to.name}…`));
    link.send({ cmd: how === 0 ? "move" : "copy", id: s.id, to: to.id });
  };

  let screen: { on: boolean; control?: "agent" | "person" } | undefined;

  const parse = (arg: string): string[] => arg.trim().split(/\s+/).filter(Boolean);

  return {
    link,
    onEvent(e: EngineEvent): boolean {
      if (e.ev === "computer.state") { screen = { on: e.on, ...(e.control ? { control: e.control } : {}) }; c.refresh?.(); }
      if (e.ev === "mcp.signin" && e.state === "needed") c.say(`${paint(io.color, "yellow", "!")} ${e.server} needs you to sign in. /plugins opens it.`);
      if (e.ev === "caps") caps = { ...(e.folders ? { folders: e.folders } : {}) };
      if (e.ev === "importable") { const before = cloudWaiting; cloudWaiting = e.count; if (e.count > 0 && e.count !== before) c.say(`${paint(io.color, "cyan", "●")} ${e.count} conversation${e.count === 1 ? "" : "s"} from the cloud can be brought to this computer: /import`); }
      if (e.ev === "imported") c.say(e.count ? `${paint(io.color, "cyan", "✓")} ${importedSaid(e)} /resume lists them.` : importedSaid(e));
      if (e.ev === "moved") c.say(e.ok ? `${paint(io.color, "cyan", "✓")} ${e.copy ? "Copied." : "Moved."}` : `${paint(io.color, "yellow", "!")} ${e.msg ?? "It could not be moved."}`);
      if (e.ev === "forked" && !e.ok) c.say(`${paint(io.color, "yellow", "!")} ${e.msg ?? "It could not be forked."}`);
      return link.onEvent(e);
    },

    providers(): Promise<"back" | "switched"> {
      return providersScreen(new Kit(io, link, c.say, c.switching));
    },

    conversations,

    async folder(): Promise<void> {
      const folders = caps.folders ?? [];
      if (c.busy()) { c.say("Wait for the current reply to finish first."); return; }
      if (folders.length < 2) { c.say(folders.length ? `Only this folder is offered: ${folders[0]!.path ?? folders[0]!.name}. Add more in config.json ("folders": [...]) or by working in them.` : "No folders are offered here."); c.marker(); return; }
      const picked = await choose("Which folder?", "Where should the next conversation work?", folders.map((f) => ({ label: f.name, hint: `${f.path ?? ""}${f.current ? "  (now)" : ""}` })));
      const f = picked === undefined ? undefined : folders[picked];
      if (!f || f.current) { c.marker(); return; }
      link.send({ cmd: "new", folder: f.id });
      c.say(`${paint(io.color, "cyan", "✓")} A new conversation starts in ${paint(io.color, "bold", f.path ?? f.name)}.`);
    },

    async plugins(): Promise<void> {
      await pluginsScreen(new Kit(io, link, c.say, c.switching));
      c.marker();
    },

    trustProject(asked?: string): Promise<string | undefined> {
      return trustProjectFirst(new Kit(io, link, c.say, c.switching), asked);
    },

    async tools(): Promise<void> {
      await toolsScreen(new Kit(io, link, c.say, c.switching));
      c.marker();
    },

    artifacts(): void {
      link.ask("artifacts", { cmd: "artifacts" }, async (e) => {
        if (!e.items.length) { c.say("No conversation has written a file yet."); c.marker(); return; }
        const picked = await choose("Show which file?", "Files conversations wrote", e.items.map((a) => ({ label: a.name, hint: `${bytes(a.bytes)}, ${ago(a.updated)}${a.path ? `, ${a.path}` : ""}` })));
        const a = picked === undefined ? undefined : e.items[picked];
        if (!a) { c.marker(); return; }
        link.ask("artifact", { cmd: "artifact.read", id: a.id }, (f) => {
          if (f.text !== undefined) c.say(`${paint(io.color, "bold", f.name)}${f.truncated ? dim("  (the first 1 MB)") : ""}\n${f.text.trimEnd()}`);
          else c.say(`${paint(io.color, "bold", f.name)}  ${dim(`${f.mime}, ${bytes(f.bytes)}: a picture. Open it from ${a.path ?? "its folder"}.`)}`);
          c.marker();
        });
      });
    },

    memoryRows(): ReturnType<typeof memoryHubRows> { return memoryHubRows(new Kit(io, link, c.say, c.switching)); },

    screenControl(): "agent" | "person" | undefined { return screen?.on ? screen.control ?? "agent" : undefined; },

    async screen(stop: () => void): Promise<void> {
      const k = new Kit(io, link, c.say, c.switching);
      const now = await link.call("computer.state", { cmd: "computer.state" });
      if (typeof now === "string") { c.say(now); c.marker(); return; }
      if (!now.on) { c.say("Computer Use is off. Turn it on in /tools."); c.marker(); return; }
      const person = (now.control ?? "agent") === "person";
      const picked = await k.choose("Computer Use", "Computer Use", [{ label: person ? "Give back" : "Take over", hint: person ? "navvied goes on." : "navvied waits until you give it back." }, { label: "Stop", hint: "It stops what it is doing. The screen is yours again." }], { body: [person ? "Paused" : "Using the computer"] });
      if (picked === 0) await link.call("computer.state", { cmd: person ? "computer.giveback" : "computer.takeover" });
      else if (picked === 1) { stop(); c.say("You stopped Computer Use. The screen is yours again."); }
      c.marker();
    },

    async agents(): Promise<void> {
      await agentsScreen(new Kit(io, link, c.say, c.switching));
      c.marker();
    },

    async schedule(): Promise<void> {
      await scheduleScreen(new Kit(io, link, c.say, c.switching));
      c.marker();
    },

    async import(): Promise<void> {
      const sources = await link.call("import.sources", { cmd: "import.sources" });
      const programs = typeof sources === "string" ? [] : sources.items;
      if (!programs.length) { link.send({ cmd: "import" }); return; }
      const count = (n: number): string => `${n} conversation${n === 1 ? "" : "s"}`;
      const rows = [...(cloudWaiting > 0 ? [{ label: "The cloud", hint: count(cloudWaiting) }] : []), ...programs.map((p) => ({ label: p.name, hint: count(p.count) }))];
      const picked = await choose("Bring in from where?", "Bring conversations to this computer", rows);
      if (picked === undefined) { c.marker(); return; }
      const program = programs[picked - (cloudWaiting > 0 ? 1 : 0)];
      link.send(program ? { cmd: "import", from: program.id } : { cmd: "import" });
    },

    async export(sessionId: string | null, arg: string, folder: string): Promise<void> {
      if (!sessionId) { c.say("There is no conversation open yet."); c.marker(); return; }
      const typed = TYPED_FORMATS[arg.trim().toLowerCase()];
      const picked = typed === undefined ? await choose("Export as?", "Export this conversation", EXPORT_FORMATS.map((f) => ({ label: EXPORT_WORDS[f] }))) : undefined;
      const format: ExportFormat | undefined = typed ?? (picked === undefined ? undefined : EXPORT_FORMATS[picked]);
      if (!format) { c.marker(); return; }
      const got = await link.call("exported", { cmd: "export", id: sessionId, format });
      if (typeof got === "string") { c.say(`${paint(io.color, "yellow", "!")} ${got}`); c.marker(); return; }
      const saved = savedExport(folder, got.name, got.text);
      c.say(saved.ok ? `${paint(io.color, "cyan", "✓")} Saved to ${paint(io.color, "bold", saved.value)}` : `${paint(io.color, "yellow", "!")} ${saved.error}`);
      c.marker();
    },

    transfer(kind: "move" | "copy", arg: string, sessionId: string | null): void {
      const [to] = parse(arg);
      if (!sessionId) { c.say("There is no conversation open yet."); return; }
      if (!to) { c.say(`usage: /${kind} <computer id>   (the ids are on navvied.com, in your computers)`); return; }
      link.send({ cmd: kind, id: sessionId, to });
    },
  };
}
