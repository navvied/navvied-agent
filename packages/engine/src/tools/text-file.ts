import { isUtf8 } from "node:buffer";
import { OLD_ENCODINGS, type OldEncoding, oldEncodingOf, writeAs } from "./old-encodings.ts";
import { replaceWhole } from "../state-file.ts";

type Unicode = "utf8" | "utf16le" | "utf16be";
type Encoding = Unicode | OldEncoding;
export interface Layout { encoding: Encoding; marked: boolean; eol: "lf" | "crlf" | "mixed" }
export const PLAIN_TEXT: Layout = { encoding: "utf8", marked: false, eol: "lf" };

const MARKS: Readonly<Record<Unicode, readonly number[]>> = { utf8: [0xef, 0xbb, 0xbf], utf16le: [0xff, 0xfe], utf16be: [0xfe, 0xff] };
const DECODER: Readonly<Record<Unicode, string>> = { utf8: "utf-8", utf16le: "utf-16le", utf16be: "utf-16be" };
const isOld = (e: Encoding): e is OldEncoding => e in OLD_ENCODINGS;
const markOf = (e: Encoding, marked: boolean): readonly number[] => (marked && !isOld(e) ? MARKS[e] : []);
export const decoderFor = (e: Encoding, fatal = false): TextDecoder => new TextDecoder((isOld(e) ? e : DECODER[e]) as "utf-8", { fatal });
export const oldNameOf = (e: Encoding): string | undefined => (isOld(e) ? OLD_ENCODINGS[e] : undefined);
const LOOKED_AT = 4_096;
const LEAST_UNMARKED = 4;
const ZEROS_OF_UTF16 = 0.4;
const NOT_TEXT = /[\u0000-\u0008\u000e-\u001a\u001c-\u001f\ufffd]/;

function unmarkedUtf16(bytes: Uint8Array): Unicode | undefined {
  if (bytes.length < LEAST_UNMARKED || bytes.length % 2) return undefined;
  const head = bytes.subarray(0, LOOKED_AT), zeros = [0, 0];
  for (let i = 0; i < head.length; i++) if (head[i] === 0) zeros[i % 2]!++;
  const [even, odd] = [zeros[0]! / (head.length / 2), zeros[1]! / (head.length / 2)];
  const guess = odd >= ZEROS_OF_UTF16 && even === 0 ? "utf16le" : even >= ZEROS_OF_UTF16 && odd === 0 ? "utf16be" : undefined;
  return guess && !NOT_TEXT.test(decoderFor(guess).decode(head)) ? guess : undefined;
}

export function storedAs(bytes: Uint8Array): { encoding: Encoding; marked: boolean } | undefined {
  for (const [name, mark] of Object.entries(MARKS)) if (mark.every((x, i) => bytes[i] === x)) return { encoding: name as Unicode, marked: true };
  const unmarked = unmarkedUtf16(bytes);
  if (unmarked) return { encoding: unmarked, marked: false };
  if (bytes.includes(0)) return undefined;
  return { encoding: (isUtf8(bytes) || mostlyUtf8(bytes) ? undefined : oldEncodingOf(bytes)) ?? "utf8", marked: false };
}

function mostlyUtf8(bytes: Uint8Array): boolean {
  let broken = 0, whole = 0;
  for (const c of new TextDecoder().decode(bytes)) if (c === "\ufffd") broken++; else if (c > "\u007f") whole++;
  return whole > broken;
}

export function shownText(bytes: Uint8Array): string | undefined {
  const as = storedAs(bytes);
  return as && decoderFor(as.encoding).decode(bytes.subarray(markOf(as.encoding, as.marked).length)).replace(/\r\n/g, "\n");
}

const NOT_KEPT = "is not text that can be written back exactly as it is stored, so it cannot be edited here without damaging it. Change it with a shell command that keeps its encoding, or ask the person.";

export function decode(bytes: Uint8Array): { text: string; layout: Layout } | { error: string } {
  const { encoding, marked } = storedAs(bytes) ?? { encoding: "utf8" as const, marked: false };
  let text: string;
  try { text = decoderFor(encoding, true).decode(bytes.subarray(markOf(encoding, marked).length)); }
  catch { return { error: NOT_KEPT }; }
  if (isOld(encoding)) { const again = writeAs(text, encoding); if ("cannot" in again || !again.equals(bytes)) return { error: NOT_KEPT }; }
  const crlf = (text.match(/\r\n/g) ?? []).length, lf = (text.match(/\n/g) ?? []).length - crlf;
  return { text, layout: { encoding, marked, eol: crlf && !lf ? "crlf" : crlf ? "mixed" : "lf" } };
}

export const forModel = (text: string, l: Layout): string => (l.eol === "crlf" ? text.replace(/\r\n/g, "\n") : text);

export function encode(text: string, l: Layout): Buffer {
  const body = l.eol === "crlf" ? text.replace(/\r?\n/g, "\r\n") : text;
  if (isOld(l.encoding)) {
    const kept = writeAs(body, l.encoding);
    if ("cannot" in kept) throw new Error(`${kept.cannot.slice(0, 5).join(" ")} cannot be written in ${OLD_ENCODINGS[l.encoding]}, the encoding this file is stored in. Nothing was changed. Use other characters, or convert the file to UTF-8 first if the person wants that.`);
    return kept;
  }
  const bytes = l.encoding === "utf8" ? Buffer.from(body, "utf8") : l.encoding === "utf16le" ? Buffer.from(body, "utf16le") : Buffer.from(body, "utf16le").swap16();
  return l.marked ? Buffer.concat([Buffer.from(MARKS[l.encoding]), bytes]) : bytes;
}

export const writeAtomic = replaceWhole;
