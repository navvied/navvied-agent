const ARROWS: Record<string, string> = { up: "A", down: "B", right: "C", left: "D", home: "H", end: "F" };
const NUMBERED: Record<string, number> = { insert: 2, delete: 3, pageup: 5, pagedown: 6, f5: 15, f6: 17, f7: 18, f8: 19, f9: 20, f10: 21, f11: 23, f12: 24 };
const FIRST_FUNCTION: Record<string, string> = { f1: "P", f2: "Q", f3: "R", f4: "S" };
const PLAIN: Record<string, string> = { enter: "\r", return: "\r", tab: "\t", esc: "\x1b", escape: "\x1b", space: " ", backspace: "\x7f" };
const MODIFIERS: Record<string, number> = { shift: 1, alt: 2, option: 2, ctrl: 4, control: 4 };
const CONTROLLED = /^[a-z@[\\\]^_]$/;

export const KEY_NAMES = "enter, tab, esc, space, backspace, delete, up, down, left, right, home, end, pageup, pagedown, f1 to f12, ctrl+c, alt+x, shift+tab";

export function keyBytes(name: string, applicationKeys = false): string | undefined {
  const parts = name.trim().toLowerCase().replace(/[-_ ](?=.)/g, "+").split("+"), key = parts.pop()!.replace(/^arrow/, "");
  const modifiers = parts.map((p) => MODIFIERS[p]);
  const joined = name.trim().replace(/[-_ ]/g, "");
  if (modifiers.some((m) => m === undefined)) return joined === name ? undefined : keyBytes(joined, applicationKeys);
  const held = modifiers.reduce<number>((all, m) => all | m!, 0), code = held ? `;${held + 1}` : "";
  if (ARROWS[key]) return held ? `\x1b[1${code}${ARROWS[key]}` : `\x1b${applicationKeys ? "O" : "["}${ARROWS[key]}`;
  if (NUMBERED[key]) return `\x1b[${NUMBERED[key]}${code}~`;
  if (FIRST_FUNCTION[key]) return held ? `\x1b[1${code}${FIRST_FUNCTION[key]}` : `\x1bO${FIRST_FUNCTION[key]}`;
  if (key === "tab" && held === MODIFIERS.shift) return "\x1b[Z";
  const letter = PLAIN[key] ?? (key.length === 1 ? key : undefined);
  if (letter === undefined) return undefined;
  const controlled = held & MODIFIERS.ctrl! ? letter === " " ? "\0" : CONTROLLED.test(letter) ? String.fromCharCode(letter.charCodeAt(0) & 0x1f) : undefined : held & MODIFIERS.shift! ? letter.toUpperCase() : letter;
  return controlled === undefined ? undefined : `${held & MODIFIERS.alt! ? "\x1b" : ""}${controlled}`;
}
