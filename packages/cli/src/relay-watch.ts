import { Presence, type Failed, type WireSocket } from "@navvied/protocol";
import type { ComputerIdentity } from "./computer-identity.ts";

export interface RelayWatchOptions {
  url: () => string;
  identity: () => Promise<ComputerIdentity>;
  changed(computer: string, up: boolean): void;
  backoff?: readonly number[];
  failed?: Failed;
}

export class RelayWatch {
  readonly #presence: Presence;
  #up = new Set<string>();

  constructor(o: RelayWatchOptions) {
    this.#presence = new Presence({
      url: o.url,
      sockets: (url) => new WebSocket(url) as unknown as WireSocket,
      device: o.identity,
      ...(o.backoff ? { backoff: o.backoff } : {}),
      ...(o.failed ? { failed: o.failed } : {}),
      changed: (on) => {
        const now = new Set([...on].filter(([, up]) => up).map(([c]) => c));
        for (const c of this.#up) if (!now.has(c)) o.changed(c, false);
        for (const c of now) if (!this.#up.has(c)) o.changed(c, true);
        this.#up = now;
      },
    });
  }

  watch(computers: readonly string[]): void { this.#presence.watch([...new Set(computers)].sort()); }

  stop(): void { this.#presence.stop(); }
}
