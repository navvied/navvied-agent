import { changeIfPossible, isNumber, isText, listOf, optional, readState, shaped, writeAtomically } from "@navvied/engine";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface Place { id: string; host: string; name: string; port?: number; key?: string }

const HOST = /^(?:[A-Za-z0-9._-]{1,64}@)?[A-Za-z0-9._:\[\]-]{1,253}$/;
const MOST_PLACES = 100;
const holdsPlaces = shaped({ places: listOf(shaped({ id: isText, host: isText, name: isText, port: optional(isNumber), key: optional(isText) })) });

export const hostRefusal = (host: string): string | undefined =>
  HOST.test(host) && !host.startsWith("-") ? undefined : "Give the server as user@address, or a name from your SSH configuration.";

export function configuredHosts(home: string | undefined): string[] {
  if (!home) return [];
  let text: string;
  try { text = readFileSync(join(home, ".ssh", "config"), "utf8"); } catch { return []; }
  const names = text.split(/\r?\n/).flatMap((line) => { const m = /^\s*Host\s+(.+)$/i.exec(line); return m ? m[1]!.trim().split(/\s+/) : []; });
  return [...new Set(names.filter((name) => !/[*?!]/.test(name)))];
}

export class PlaceBook {
  #places: Place[] | undefined;

  constructor(private readonly file: string) {}

  list(): readonly Place[] { return (this.#places ??= readState<{ places: Place[] }>(this.file, holdsPlaces)?.places ?? []); }

  get(id: string): Place | undefined { return this.list().find((p) => p.id === id); }

  add(asked: { host: string; port?: number; key?: string; name?: string }): Place | { error: string } {
    const refused = hostRefusal(asked.host);
    if (refused) return { error: refused };
    if (asked.port !== undefined && !(Number.isInteger(asked.port) && asked.port > 0 && asked.port < 65536)) return { error: "The port is a number from 1 to 65535." };
    const had = this.list().find((p) => p.host === asked.host && p.port === asked.port);
    if (had) return had;
    if (this.list().length >= MOST_PLACES) return { error: `At most ${MOST_PLACES} servers can be kept.` };
    const place: Place = { id: randomUUID(), host: asked.host, name: asked.name?.trim() || asked.host, ...(asked.port ? { port: asked.port } : {}), ...(asked.key ? { key: asked.key } : {}) };
    this.#save([...this.list(), place]);
    return place;
  }

  remove(id: string): boolean {
    if (!this.get(id)) return false;
    this.#save(this.list().filter((p) => p.id !== id));
    return true;
  }

  #save(places: Place[]): void {
    changeIfPossible(this.file, () => {
      writeAtomically(this.file, JSON.stringify({ version: 1, places }));
      this.#places = places;
    });
  }
}
