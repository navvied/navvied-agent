import { oldEncodingOf, type OldEncoding } from "./tools/old-encodings.ts";

const NOTHING = new Uint8Array(0);
const LONGEST_START = 3;
const SAMPLE_BYTES = 8_000;
const LINE_END = 0x0a;
const REDRAWS = new Set([0x07, 0x08, 0x0d, 0x1b]);

function lettersNeeded(first: number): number { return first >= 0xf0 ? 4 : first >= 0xe0 ? 3 : 2; }

function unfinished(bytes: Uint8Array): number {
  for (let back = 1; back <= LONGEST_START && back <= bytes.length; back++) {
    const byte = bytes[bytes.length - back]!;
    if (byte < 0x80) return 0;
    if (byte >= 0xc0) return lettersNeeded(byte) > back ? back : 0;
  }
  return 0;
}

const modern = (bytes: Uint8Array): string | undefined => { try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return undefined; } };

function withoutBrokenStart(bytes: Uint8Array): Uint8Array {
  let from = 0;
  while (from < LONGEST_START && bytes[from]! >= 0x80 && bytes[from]! < 0xc0) from++;
  return bytes.subarray(from);
}

export class OutputText {
  #rest: Uint8Array = NOTHING;
  #sample: Uint8Array = NOTHING;
  #old: OldEncoding | undefined;

  constructor(private midway = false) {}

  push(bytes: Uint8Array): string {
    const given = this.midway ? withoutBrokenStart(bytes) : bytes;
    this.midway &&= !bytes.length;
    const all = this.#rest.length ? Buffer.concat([this.#rest, given]) : given;
    const kept = unfinished(all);
    this.#rest = kept ? all.slice(all.length - kept) : NOTHING;
    return this.#read(all.subarray(0, all.length - kept));
  }

  end(): string {
    const last = this.#rest;
    this.#rest = NOTHING;
    return this.#old ? this.#read(last) : new TextDecoder().decode(last);
  }

  #read(bytes: Uint8Array): string {
    if (!bytes.length) return "";
    const whole = modern(bytes);
    if (whole !== undefined) return whole;
    let text = "";
    for (let from = 0; from < bytes.length;) {
      const end = bytes.indexOf(LINE_END, from), to = end < 0 ? bytes.length : end + 1, line = bytes.subarray(from, to);
      text += modern(line) ?? this.#inOldEncoding(line);
      from = to;
    }
    return text;
  }

  #inOldEncoding(line: Uint8Array): string {
    if (this.#sample.length < SAMPLE_BYTES) {
      this.#sample = Buffer.concat([this.#sample, line.filter((b) => !REDRAWS.has(b))]);
      this.#old = oldEncodingOf(this.#sample) ?? this.#old;
    }
    return new TextDecoder((this.#old ?? "utf-8") as "utf-8").decode(line);
  }
}
