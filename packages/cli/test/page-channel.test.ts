import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newIdentity, signPage, type Identity } from "@navvied/protocol";
import { keptPage, takeNewestPage, pageVersion, type PageChannel } from "../src/page-channel.ts";
import { servedPages } from "../src/served-pages.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const servers: { stop(force?: boolean): void }[] = [];
afterAll(hook("the page channel tests remove what they made", async () => { for (const s of servers) s.stop(true); await removeTrees(dirs); }), HOOK_MS);

const BUILT_IN = { "/index.html": "<p>built in</p>", "/main-old.js": "old chunk" };
const sha256 = (text: string): string => new Bun.CryptoHasher("sha256").update(text).digest("hex");

async function channel(signer?: Identity) {
  const navvied = await newIdentity(true), files = new Map<string, string>(), state = mkdtempSync(join(tmpdir(), "navvied-page-"));
  dirs.push(state);
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => { const body = files.get(new URL(req.url).pathname); return body === undefined ? new Response("not found", { status: 404 }) : new Response(body); } });
  servers.push(server);
  const publish = async (page: Record<string, string>, needs = "0.4.8", by: Identity = signer ?? navvied, served?: string): Promise<string> => {
    const text = JSON.stringify(page), bundle = sha256(text);
    files.set(`/page/${bundle}.json`, served ?? text);
    files.set("/page/channel.json", JSON.stringify(await signPage(by, bundle, needs)));
    return bundle;
  };
  const logged: string[] = [];
  const c: PageChannel = { env: { XDG_STATE_HOME: state, NAVVIED_PAGE_CHANNEL: `http://127.0.0.1:${server.port}/page` }, engine: "0.4.8", fetch, key: navvied.publicKey, logged: (line) => { logged.push(line); } };
  return { c, publish, logged, state, stop: () => server.stop(true) };
}

describe("the signed page channel", () => {
  test("a page navvied signed is taken, kept for the next start and served; a tab still on the page before gets its chunks", async () => {
    const ch = await channel();
    await ch.publish({ "/index.html": "<p>new</p>", "/main-new.js": "new chunk" });
    const served = servedPages(ch.c, BUILT_IN);
    await served.ready;
    expect([served.file("/index.html"), served.file("/main-new.js"), served.file("/main-old.js"), served.file("/missing.js")]).toEqual(["<p>new</p>", "new chunk", "old chunk", undefined]);
    expect(await keptPage(ch.c)).toEqual({ "/index.html": "<p>new</p>", "/main-new.js": "new chunk" });
    ch.stop();
    const offline = servedPages(ch.c, BUILT_IN);
    await offline.ready;
    expect(offline.file("/index.html"), "offline, the kept page is served").toBe("<p>new</p>");
  });

  test("a page signed by anyone else, one whose bytes differ from what was signed, or one that needs a newer engine is never used", async () => {
    const ch = await channel();
    await ch.publish({ "/index.html": "<p>forged</p>" }, "0.4.8", await newIdentity(true));
    expect((await takeNewestPage(ch.c, pageVersion(BUILT_IN))).said).toBe("refused");
    await ch.publish({ "/index.html": "<p>signed</p>" }, "0.4.8", undefined, JSON.stringify({ "/index.html": "<p>swapped</p>" }));
    expect((await takeNewestPage(ch.c, pageVersion(BUILT_IN))).said).toBe("refused");
    await ch.publish({ "/index.html": "<p>for later engines</p>" }, "0.5.0");
    expect((await takeNewestPage(ch.c, pageVersion(BUILT_IN))).said).toBe("too new");
    expect(await keptPage(ch.c)).toBeUndefined();
    const served = servedPages(ch.c, BUILT_IN);
    await served.ready;
    expect(served.file("/index.html")).toBe("<p>built in</p>");
  });

  test("a kept page changed on disk is not served, the same page is not fetched twice, and publishing an earlier page rolls every engine back to it", async () => {
    const ch = await channel();
    const first = { "/index.html": "<p>one</p>" }, second = { "/index.html": "<p>two</p>" };
    await ch.publish(first);
    expect((await takeNewestPage(ch.c, pageVersion(BUILT_IN))).said).toBe("taken");
    expect((await takeNewestPage(ch.c, pageVersion(first))).said).toBe("same");
    await ch.publish(second);
    expect((await takeNewestPage(ch.c, pageVersion(first))).said).toBe("taken");
    await ch.publish(first);
    expect(await takeNewestPage(ch.c, pageVersion(second))).toMatchObject({ said: "taken", page: first });
    const file = join(ch.state, "navvied", "page-channel.json"), kept = JSON.parse(readFileSync(file, "utf8")) as { files: Record<string, string> };
    kept.files["/index.html"] = "<p>changed on disk</p>";
    writeFileSync(file, JSON.stringify(kept));
    expect(await keptPage(ch.c)).toBeUndefined();
  });

  test("with the channel off nothing is asked for", async () => {
    const ch = await channel();
    let asked = 0;
    expect((await takeNewestPage({ ...ch.c, env: { ...ch.c.env, NAVVIED_PAGE_CHANNEL: "off" }, fetch: (() => { asked++; return Promise.reject(new Error("no")); }) as unknown as typeof fetch }, "x")).said).toBe("unreachable");
    expect(asked).toBe(0);
  });
});
