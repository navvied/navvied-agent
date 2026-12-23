import { Opener, Sealer, importIdentity, inviteFromLink, newIdentity, offerLink, signPairing, signRelayHello, type Identity } from "@navvied/protocol";

const ownKeys = new Map<string, Promise<Identity>>();

export const ownKeyOf = (link: string): Promise<Identity> => {
  let key = ownKeys.get(link);
  if (!key) ownKeys.set(link, (key = newIdentity(true)));
  return key;
};

export interface JoinOptions {
  relay: string;
  computer: string;
  identity: Identity;
  helloExtra?: object;
  staleFirst?: true;
}

const STALE_FRAME = "c3RhbGUgZnJvbSBhIGxpbmsgdGhhdCBpcyBnb25l";

export async function joinRelay(o: JoinOptions) {
  const ws = new WebSocket(o.relay, { headers: { origin: "https://beta.example" } } as never);
  const events: Record<string, unknown>[] = [];
  const raw: string[] = [];
  let closeCode: number | undefined;
  let frames = 0;
  let channel: { sealer: Sealer; opener: Opener } | undefined;
  let offer: Awaited<ReturnType<typeof offerLink>> | undefined;
  let linkedNow: () => void = () => undefined;
  const linked = new Promise<void>((done) => { linkedNow = done; });
  let answeredNow: () => void = () => undefined;
  const answered = new Promise<void>((done) => { answeredNow = done; });
  let incoming: Promise<void> = Promise.resolve();
  let outgoing: Promise<void> = Promise.resolve();
  const handle = async (text: string): Promise<void> => {
    raw.push(text);
    const msg = JSON.parse(text) as { t: string; n?: string; d?: string };
    if (msg.t === "challenge") ws.send(JSON.stringify({ t: "hello", role: "client", c: o.computer, k: o.identity.publicKey, s: await signRelayHello(o.identity, { nonce: msg.n!, role: "client", channel: o.computer }) }));
    else if (msg.t === "waiting") { channel = undefined; offer = undefined; answeredNow(); }
    else if (msg.t === "ready") {
      if (o.staleFirst) ws.send(JSON.stringify({ t: "d", d: STALE_FRAME }));
      offer = await offerLink(o.identity, o.computer);
      ws.send(JSON.stringify({ t: "d", d: offer.frame }));
      answeredNow();
    }
    else if (msg.t === "d" && !channel) {
      const link = await offer!.finish(msg.d!);
      channel = { sealer: new Sealer(link, "client"), opener: new Opener(link, "engine") };
      linkedNow();
    } else if (msg.t === "d") {
      frames++;
      for (const line of (await channel!.opener.open(msg.d!)).split("\n")) if (line.trim()) events.push(JSON.parse(line));
    }
  };
  ws.onmessage = (m) => { incoming = incoming.then(() => handle(String(m.data))).catch(() => undefined); };
  ws.onclose = (e) => { closeCode = e.code; answeredNow(); };
  await answered;
  const send = (value: unknown): Promise<void> => (outgoing = outgoing.then(async () => {
    await linked;
    ws.send(JSON.stringify({ t: "d", d: await channel!.sealer.seal(typeof value === "string" ? value : JSON.stringify(value)) }));
  }));
  return {
    ws, events, raw, send, linked,
    closed: (): number | undefined => closeCode,
    frames: (): number => frames,
    isLinked: (): boolean => channel !== undefined,
    said: (): string => events.filter((e) => e.ev === "text").map((e) => String(e.text)).join(""),
    hello: (since = 0) => send({ navvied: "hello", since, ...o.helloExtra }),
    close: (): void => { ws.close(); },
  };
}

export type RelayPage = Awaited<ReturnType<typeof joinRelay>>;

export async function relayPage(relay: string, link: string, options: { as?: "invite" | "own"; own?: Identity; name?: string; staleFirst?: true } = {}): Promise<RelayPage> {
  const found = inviteFromLink(new URL(link).hash)!;
  const own = options.own ?? await ownKeyOf(link);
  const stale = options.staleFirst ? { staleFirst: options.staleFirst } : {};
  if (options.as === "own") return joinRelay({ relay, computer: found.computer, identity: own, ...stale });
  const linkKey = await importIdentity(found.invite);
  const proof = await signPairing(own, { computer: found.computer, invite: linkKey.publicKey });
  return joinRelay({ relay, computer: found.computer, identity: linkKey, ...stale, helloExtra: { key: own.publicKey, proof, ...(options.name ? { name: options.name } : {}) } });
}
