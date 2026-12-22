import { mkdirSync, createReadStream } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { ChildProcess } from "@navvied/engine";
import { LineSplitter, type Command } from "@navvied/protocol";
import type { Place, PlaceBook } from "./places.ts";
import { openSsh, sshArgv, type Forward } from "./ssh-link.ts";

type Env = Record<string, string | undefined>;
type State = "connecting" | "installing" | "ready" | "lost" | "failed";

export interface AwayWindow { send(line: string): unknown }
export interface ForwardModel { base: string; headers: Record<string, string>; model: string; api: string; window: number }
export interface Gate { base: string; headers: Record<string, string> }

export interface AwayDeps {
  places: PlaceBook;
  env: Env;
  version: string;
  self: readonly string[];
  askpass(): { file: string; url: (token: string) => string };
  stamp(event: object): string;
  site: string;
  model(window: AwayWindow): ForwardModel | "program" | undefined;
  gate(token: string, gate: Gate | undefined): void;
  localPort(): number;
}

const REMOTE = '"$HOME/.local/bin/navvied"';
const SENT_PROGRAM = `mkdir -p "$HOME/.local/bin" && cat > ${REMOTE}.new && chmod 755 ${REMOTE}.new && mv -f ${REMOTE}.new ${REMOTE}`;
const PROGRAM_BRAIN_SAID = "The model in use here runs through a program you are signed in to, so the server uses its own sign-in.";
const FORWARDED_PORTS = { first: 40_000, span: 20_000 } as const;
const RECONNECT_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
const KEPT_OPEN_S = 600;
const STAYS_HERE: ReadonlySet<Command["cmd"]> = new Set<Command["cmd"]>(["place", "places", "place.add", "place.remove", "place.answer", "devices", "devices.remove", "device.answer", "remote.link", "engine.stop", "web.link", "account.refresh", "account.login", "account.logout", "account.signin", "account.signin.code", "account.signin.cancel", "account.signout", "window"]);
const SYSTEMS: Record<string, string> = { linux: "Linux", darwin: "Darwin" };
const PROCESSORS: Record<string, readonly string[]> = { x64: ["x86_64", "amd64"], arm64: ["aarch64", "arm64"] };

const quoted = (word: string): string => `'${word.replace(/'/g, `'\\''`)}'`;
export const sameSystem = (uname: string, platform: string = process.platform, arch: string = process.arch): boolean => {
  const [system, processor] = uname.trim().split(/\s+/);
  return SYSTEMS[platform] === system && (PROCESSORS[arch] ?? []).includes(processor ?? "");
};

interface Going { place: Place; folder: string | undefined; ssh?: ChildProcess; ready: boolean; held: string[]; tries: number; left: boolean; token: string; gate?: string }
interface Question { window: AwayWindow; place: string; answer(text: string | undefined): void }

export class AwayWindows {
  readonly #going = new Map<AwayWindow, Going>();
  readonly #tokens = new Map<string, AwayWindow>();
  readonly #questions = new Map<string, Question>();
  readonly #shared = join(tmpdir(), `navvied-ssh-${process.getuid?.() ?? "me"}`);

  constructor(private readonly d: AwayDeps) {}

  isAway(window: AwayWindow): boolean { return this.#going.has(window); }

  staysHere(cmd: Command["cmd"]): boolean { return STAYS_HERE.has(cmd); }

  goTo(window: AwayWindow, placeId: string | undefined, folder: string | undefined): string | undefined {
    this.leave(window);
    if (placeId === undefined) return undefined;
    const place = this.d.places.get(placeId);
    if (!place) return "That server is not on this computer's list.";
    const token = randomUUID();
    this.#tokens.set(token, window);
    const going: Going = { place, folder, ready: false, held: [], tries: 0, left: false, token };
    this.#going.set(window, going);
    void this.#connect(window, going);
    return undefined;
  }

  forward(window: AwayWindow, text: string): boolean {
    const going = this.#going.get(window);
    if (!going) return false;
    if (going.ready && going.ssh?.stdin?.writable) going.ssh.stdin.write(`${text}\n`); else going.held.push(text);
    return true;
  }

  leave(window: AwayWindow): void {
    const going = this.#going.get(window);
    if (!going) return;
    going.left = true;
    this.#going.delete(window);
    this.#tokens.delete(going.token);
    going.ssh?.stdin?.end();
    if (going.gate) this.d.gate(going.gate, undefined);
    for (const [id, q] of this.#questions) if (q.window === window) { this.#questions.delete(id); q.answer(undefined); }
    if (![...this.#going.values()].some((g) => g.place.id === going.place.id)) this.#closeShared(going);
  }

  leaveAll(): void { for (const window of [...this.#going.keys()]) this.leave(window); }

  #closeShared(going: Going): void {
    if (process.platform === "win32") return;
    const ssh = this.#ssh(going, "", undefined, ["-O", "exit"]);
    ssh.stdin?.end();
  }

  asked(token: string, prompt: string): Promise<string | undefined> {
    const window = this.#tokens.get(token), going = window && this.#going.get(window);
    if (!window || !going) return Promise.resolve(undefined);
    const id = randomUUID(), secret = !/\(yes\/no/.test(prompt);
    return new Promise((answer) => {
      this.#questions.set(id, { window, place: going.place.id, answer });
      window.send(this.d.stamp({ ev: "place.asking", id, place: going.place.id, prompt: prompt.trim(), secret }));
    });
  }

  answer(window: AwayWindow, id: string, text: string | undefined): boolean {
    const q = this.#questions.get(id);
    if (!q || q.window !== window) return false;
    this.#questions.delete(id);
    window.send(this.d.stamp({ ev: "place.asked", id }));
    q.answer(text);
    return true;
  }

  #tell(window: AwayWindow, going: Going, state: State, said?: string): void {
    if (!going.left) window.send(this.d.stamp({ ev: "place.state", place: going.place.id, state, ...(said ? { said } : {}) }));
  }

  #ssh(going: Going, remote: string, forward?: Forward, control: readonly string[] = []): ChildProcess {
    const askpass = this.d.askpass();
    mkdirSync(this.#shared, { recursive: true, mode: 0o700 });
    const sharing = process.platform === "win32" ? [] : ["-o", "ControlMaster=auto", "-o", `ControlPath=${join(this.#shared, "%C")}`, "-o", `ControlPersist=${KEPT_OPEN_S}`];
    const [program, ...rest] = sshArgv(going.place, [remote], this.d.env, forward);
    return openSsh([program!, ...sharing, ...control, ...rest], this.d.env, { file: askpass.file, url: askpass.url(going.token) });
  }

  #run(going: Going, remote: string, input?: string): Promise<{ code: number | null; out: string; said: string }> {
    return new Promise((done) => {
      const ssh = this.#ssh(going, remote);
      let out = "", said = "";
      ssh.stdout?.on("data", (part: Buffer) => { out += part.toString(); });
      ssh.stderr?.on("data", (part: Buffer) => { said += part.toString(); });
      ssh.on("error", (error) => done({ code: null, out, said: error.message }));
      ssh.on("close", (code) => done({ code, out, said }));
      if (input) createReadStream(input).pipe(ssh.stdin!); else ssh.stdin?.end();
    });
  }

  async #ensureProgram(window: AwayWindow, going: Going): Promise<string | undefined> {
    const probe = await this.#run(going, `${REMOTE} --version 2>/dev/null; echo; uname -sm`);
    if (probe.code !== 0) return lastLine(probe.said) || "The server could not be reached.";
    const [version = "", uname = ""] = probe.out.split("\n").map((l) => l.trim()).filter((l, i) => i === 0 || l);
    if (version === this.d.version) return undefined;
    this.#tell(window, going, "installing");
    const compiled = this.d.self.length === 1;
    const sent = compiled && sameSystem(uname)
      ? await this.#run(going, SENT_PROGRAM, this.d.self[0])
      : await this.#run(going, `curl -fsSL ${quoted(`${this.d.site.replace(/\/+$/, "")}/install.sh`)} | sh -s -- --version ${quoted(`v${this.d.version}`)}`);
    return sent.code === 0 ? undefined : `navvied could not be installed on the server: ${lastLine(sent.said) || "the installer failed"}`;
  }

  async #connect(window: AwayWindow, going: Going): Promise<void> {
    this.#tell(window, going, "connecting");
    const refused = await this.#ensureProgram(window, going);
    if (going.left) return;
    if (refused) { this.#tell(window, going, going.tries ? "lost" : "failed", refused); if (going.tries) this.#again(window, going); return; }
    const model = this.d.model(window);
    if (model === "program") window.send(this.d.stamp({ ev: "notice", msg: PROGRAM_BRAIN_SAID }));
    const forward: Forward | undefined = typeof model === "object" ? { remote: FORWARDED_PORTS.first + Math.floor(Math.random() * FORWARDED_PORTS.span), local: this.d.localPort() } : undefined;
    if (going.gate) this.d.gate(going.gate, undefined);
    going.gate = undefined;
    if (forward && typeof model === "object") { going.gate = randomUUID(); this.d.gate(going.gate, { base: model.base, headers: model.headers }); }
    const ssh = going.ssh = this.#ssh(going, [REMOTE, "serve", "--stdio", "--keep", ...(forward ? ["--env-from-stdin"] : []), ...(going.folder ? ["--cwd", quoted(going.folder)] : [])].join(" "), forward);
    if (forward && typeof model === "object") ssh.stdin?.write(`${JSON.stringify({ NAVVIED_BASE_URL: `http://127.0.0.1:${forward.remote}/model/${going.gate}`, NAVVIED_MODEL: model.model, NAVVIED_API: model.api, NAVVIED_WINDOW: String(model.window), NAVVIED_API_KEY: going.gate })}\n`);
    const lines = new LineSplitter();
    let said = "";
    ssh.stderr?.on("data", (part: Buffer) => { said += part.toString(); });
    ssh.stdout?.on("data", (part: Buffer) => {
      for (const line of lines.push(part.toString())) this.#pass(window, going, line);
    });
    ssh.on("close", () => {
      going.ssh = undefined;
      going.ready = false;
      if (going.left) return;
      this.#tell(window, going, "lost", lastLine(said));
      this.#again(window, going);
    });
  }

  #pass(window: AwayWindow, going: Going, line: string): void {
    let event: Record<string, unknown>;
    try { event = JSON.parse(line) as Record<string, unknown>; } catch { return; }
    if (event.ev === "engine") return;
    if (event.ev === "synced" && !going.ready) {
      going.ready = true;
      going.tries = 0;
      this.#tell(window, going, "ready");
      for (const text of going.held.splice(0)) going.ssh?.stdin?.write(`${text}\n`);
    }
    const { seq: _seq, ...rest } = event;
    window.send(this.d.stamp(rest));
  }

  #again(window: AwayWindow, going: Going): void {
    const wait = RECONNECT_MS[Math.min(going.tries++, RECONNECT_MS.length - 1)]!;
    setTimeout(() => { if (!going.left) void this.#connect(window, going); }, wait).unref?.();
  }
}

const lastLine = (text: string): string => text.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
