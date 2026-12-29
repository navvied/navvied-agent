const BLANK = " ";
const TAB = 8;
const LINES: Record<string, string> = { j: "┘", k: "┐", l: "┌", m: "└", n: "┼", q: "─", t: "├", u: "┤", v: "┴", w: "┬", x: "│", a: "▒", "`": "◆", "~": "•" };
export const SEQUENCE = /\x1b(?:\[([<=>?]?)([\d;:]*)([ -/]*)([@-~])|\][^\x07\x1b]*(?:\x07|\x1b\\)|[P^_X][^\x1b]*\x1b\\|([()*+])(.)|([ #%])(.)|([^[\]P^_X()*+ #%]))/sy;
const LONGEST_SEQUENCE = 4_000;
const OTHER_SCREEN = new Set(["47", "1047", "1049"]);

interface Place { row: number; column: number }

export class Screen {
  #cells: string[][];
  #first: { cells: string[][]; at: Place; saved: Place } | undefined;
  #at: Place = { row: 0, column: 0 };
  #saved: Place = { row: 0, column: 0 };
  #top = 0;
  #bottom: number;
  #lines = false;
  #rest = "";
  #replies = "";
  #drawn = false;
  applicationKeys = false;
  bracketedPaste = false;

  constructor(readonly columns: number, readonly rows: number) {
    this.#cells = this.#empty();
    this.#bottom = rows - 1;
  }

  get full(): boolean { return this.#first !== undefined; }

  get cursor(): Place { return { row: this.#at.row + 1, column: Math.min(this.#at.column, this.columns - 1) + 1 }; }

  takeDrawn(): boolean { const drawn = this.#drawn; this.#drawn = false; return drawn || this.full; }

  text(): string { return this.#cells.map((row) => row.join("").trimEnd()).join("\n").trimEnd(); }

  write(text: string): string {
    this.#replies = "";
    const all = this.#rest + text;
    this.#rest = "";
    for (let i = 0; i < all.length;) {
      if (all[i] !== "\x1b") { const code = all.codePointAt(i)!, letter = code < 0x10000 ? all[i]! : String.fromCodePoint(code); this.#letter(letter); i += letter.length; continue; }
      SEQUENCE.lastIndex = i;
      const found = SEQUENCE.exec(all);
      if (!found) {
        if (all.length - i < LONGEST_SEQUENCE) { this.#rest = all.slice(i); break; }
        i++;
        continue;
      }
      this.#sequence(found);
      i += found[0].length;
    }
    return this.#replies;
  }

  #empty = (): string[][] => Array.from({ length: this.rows }, () => this.#blankRow());
  #blankRow = (): string[] => Array.from({ length: this.columns }, () => BLANK);

  #letter(letter: string): void {
    if (letter === "\n" || letter === "\v" || letter === "\f") return this.#down();
    if (letter === "\r") { this.#at.column = 0; return; }
    if (letter === "\b") { this.#at.column = Math.max(0, Math.min(this.#at.column, this.columns - 1) - 1); return; }
    if (letter === "\t") { this.#at.column = Math.min(this.columns - 1, (Math.floor(this.#at.column / TAB) + 1) * TAB); return; }
    if (letter < " " || letter === "\x7f") return;
    const width = letter <= "~" ? 1 : Bun.stringWidth(letter);
    if (!width) { this.#join(letter); return; }
    if (this.#at.column + width > this.columns) { this.#at.column = 0; this.#down(); }
    const row = this.#cells[this.#at.row]!;
    row[this.#at.column] = this.#lines ? LINES[letter] ?? letter : letter;
    if (width === 2) row[this.#at.column + 1] = "";
    this.#at.column += width;
  }

  #join(mark: string): void {
    const row = this.#cells[this.#at.row]!, before = this.#at.column - 1;
    if (before >= 0) row[row[before] === "" ? before - 1 : before] += mark;
  }

  #down(): void {
    if (this.#at.row === this.#bottom) this.#scroll(1);
    else this.#at.row = Math.min(this.rows - 1, this.#at.row + 1);
  }

  #up(): void {
    if (this.#at.row === this.#top) this.#scroll(-1);
    else this.#at.row = Math.max(0, this.#at.row - 1);
  }

  #scroll(by: number, from = this.#top): void {
    if (from < this.#top || from > this.#bottom) return;
    for (let n = Math.min(Math.abs(by), this.rows); n > 0; n--) {
      if (by > 0) { this.#cells.splice(from, 1); this.#cells.splice(this.#bottom, 0, this.#blankRow()); }
      else { this.#cells.splice(this.#bottom, 1); this.#cells.splice(from, 0, this.#blankRow()); }
    }
  }

  #move(row: number, column: number): void {
    this.#at = { row: Math.max(0, Math.min(this.rows - 1, row)), column: Math.max(0, Math.min(this.columns - 1, column)) };
  }

  #wipe(row: number, from: number, to: number): void {
    const cells = this.#cells[row];
    if (cells) for (let i = Math.max(0, from); i < Math.min(this.columns, to); i++) cells[i] = BLANK;
  }

  #sequence(found: RegExpExecArray): void {
    const [, mark = "", given = "", middle = "", command, charset, chosen, , , single] = found;
    if (charset) { if (charset === "(") this.#lines = chosen === "0"; return; }
    if (single) return this.#single(single);
    if (!command) return;
    if (middle) { if (mark === "?" && middle === "$" && command === "p") this.#replies += `\x1b[?${given};0$y`; return; }
    if (mark) return this.#marked(mark, given, command);
    this.#control(command, given.split(/[;:]/).map(Number));
  }

  #single(command: string): void {
    if (command === "7") this.#saved = { ...this.#at };
    else if (command === "8") this.#at = { ...this.#saved };
    else if (command === "D") this.#down();
    else if (command === "E") { this.#at.column = 0; this.#down(); }
    else if (command === "M") { this.#drawn = true; this.#up(); }
    else if (command === "c") { this.#cells = this.#empty(); this.#at = { row: 0, column: 0 }; this.#top = 0; this.#bottom = this.rows - 1; }
  }

  #marked(mark: string, given: string, command: string): void {
    if (command === "c") this.#replies += mark === ">" ? "\x1b[>0;0;0c" : "";
    if (mark !== "?") return;
    if (command === "n" && given === "6") this.#replies += `\x1b[?${this.cursor.row};${this.cursor.column}R`;
    if (command !== "h" && command !== "l") return;
    const on = command === "h";
    for (const mode of given.split(";")) {
      if (mode === "1") this.applicationKeys = on;
      else if (mode === "2004") this.bracketedPaste = on;
      else if (OTHER_SCREEN.has(mode)) this.#otherScreen(on);
    }
  }

  #otherScreen(on: boolean): void {
    if (on === this.full) return;
    if (on) { this.#first = { cells: this.#cells, at: { ...this.#at }, saved: this.#saved }; this.#saved = { row: 0, column: 0 }; this.#cells = this.#empty(); return; }
    ({ cells: this.#cells, at: this.#at, saved: this.#saved } = this.#first!);
    this.#first = undefined;
    this.#top = 0;
    this.#bottom = this.rows - 1;
  }

  #control(command: string, given: number[]): void {
    const n = given[0] || 1, { row, column } = this.#at, cells = this.#cells[row]!;
    if ("AFHfd".includes(command)) this.#drawn = true;
    switch (command) {
      case "A": return this.#move(row - n, column);
      case "B": case "e": return this.#move(row + n, column);
      case "C": case "a": return this.#move(row, column + n);
      case "D": return this.#move(row, Math.min(column, this.columns - 1) - n);
      case "E": return this.#move(row + n, 0);
      case "F": return this.#move(row - n, 0);
      case "G": case "`": return this.#move(row, n - 1);
      case "d": return this.#move(n - 1, column);
      case "H": case "f": return this.#move(n - 1, (given[1] || 1) - 1);
      case "J": return this.#eraseScreen(given[0] ?? 0);
      case "K": return this.#wipe(row, given[0] ? 0 : column, given[0] === 1 ? column + 1 : this.columns);
      case "L": return this.#scroll(-n, row);
      case "M": return this.#scroll(n, row);
      case "S": return this.#scroll(n);
      case "T": return this.#scroll(-n);
      case "P": cells.splice(column, n); while (cells.length < this.columns) cells.push(BLANK); return;
      case "@": cells.splice(column, 0, ...Array.from({ length: Math.min(n, this.columns) }, () => BLANK)); cells.length = this.columns; return;
      case "X": return this.#wipe(row, column, column + n);
      case "r": return this.#limitScroll(n - 1, Math.min(this.rows, given[1] || this.rows) - 1);
      case "s": this.#saved = { ...this.#at }; return;
      case "u": this.#at = { ...this.#saved }; return;
      case "n": this.#replies += given[0] === 6 ? `\x1b[${this.cursor.row};${this.cursor.column}R` : given[0] === 5 ? "\x1b[0n" : ""; return;
      case "c": this.#replies += "\x1b[?1;2c"; return;
      case "t": if (given[0] === 18) this.#replies += `\x1b[8;${this.rows};${this.columns}t`;
    }
  }

  #limitScroll(top: number, bottom: number): void {
    if (top >= bottom) return;
    this.#top = top;
    this.#bottom = bottom;
    this.#move(0, 0);
  }

  #eraseScreen(what: number): void {
    const { row, column } = this.#at;
    if (what === 0) this.#wipe(row, column, this.columns);
    if (what === 1) this.#wipe(row, 0, column + 1);
    for (let r = 0; r < this.rows; r++) if (what >= 2 || (what === 0 ? r > row : r < row)) this.#wipe(r, 0, this.columns);
  }
}
