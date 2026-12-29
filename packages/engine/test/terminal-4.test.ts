import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Jobs, LOG_MOST } from "../src/jobs.ts";
import { OutputText } from "../src/output-text.ts";
import { processStart } from "../src/platform.ts";
import { familyOf, killFamily, processTable, readMacTable, type Process } from "../src/process-table.ts";
import { spawn } from "../src/process-start.ts";
import { riskOf } from "../src/risk.ts";
import { Screen } from "../src/screen.ts";
import { keyBytes } from "../src/terminal-keys.ts";
import { bash, bashInput, bashOutput, killShell } from "../src/tools/bash.ts";
import { writeAs } from "../src/tools/old-encodings.ts";
import { FILE_MOST, cleanOutput, run } from "../src/tools/util.ts";
import type { ToolContext } from "../src/types.ts";
import { windowsStart } from "../src/windows-process.ts";
import { until } from "./helpers.ts";

const POSIX = process.platform !== "win32";
const dir = mkdtempSync(join(tmpdir(), "nv-terminal-4-"));
const open: Jobs[] = [];
const newJobs = (): Jobs => { const jobs = new Jobs(() => undefined); open.push(jobs); return jobs; };
const ctx = (jobs: Jobs): ToolContext => ({ cwd: dir, signal: new AbortController().signal, jobs, shell: {} }) as unknown as ToolContext;
const last = (jobs: Jobs): string => jobs.list().at(-1)!.id;
const alive = (pid: number): boolean => processStart(pid) !== undefined && processTable().some((p) => p.pid === pid);

afterAll(async () => { for (const jobs of open) { jobs.close(); await jobs.stopped(); } rmSync(dir, { recursive: true, force: true }); });

describe("what a program prints is read as letters", () => {
  test("a letter cut anywhere between two reads stays whole", () => {
    const bytes = Buffer.from("price €5, 日本 🙂 end");
    for (let at = 0; at <= bytes.length; at++) {
      const reader = new OutputText();
      expect(reader.push(bytes.subarray(0, at)) + reader.push(bytes.subarray(at)) + reader.end()).toBe("price €5, 日本 🙂 end");
    }
  });

  test("a line in an old encoding is read, and lines in the new one beside it stay as they are", () => {
    const old = writeAs("Привет, это обычный русский текст для проверки\n", "windows-1251") as Buffer;
    const reader = new OutputText();
    expect(reader.push(Buffer.concat([Buffer.from("готово ✓\n"), old])) + reader.end()).toBe("готово ✓\nПривет, это обычный русский текст для проверки\n");
  });

  test("a letter that never comes whole is shown as a mark, not lost in silence", () => {
    const reader = new OutputText();
    expect(reader.push(Uint8Array.of(0x61, 0xe2, 0x82)) + reader.end()).toStartWith("a\ufffd");
  });

  test.if(POSIX)("through a command and through a job", async () => {
    const jobs = newJobs(), cut = `printf '\\xe2\\x82'; sleep 0.2; printf '\\xac euro\\n'`;
    expect(await bash.run({ command: cut }, ctx(jobs))).toBe("€ euro");
    await bash.run({ command: cut, run_in_background: true }, ctx(jobs));
    expect(await bashOutput.run({ job_id: last(jobs), until: "euro" }, ctx(jobs))).toStartWith("€ euro");
  });
});

describe("a program that prints without end does not fill the disk", () => {
  test.if(POSIX)("a job's file is started again past its limit, the newest output stays, and the model is told", async () => {
    const jobs = newJobs();
    await bash.run({ command: `head -c ${LOG_MOST + 5_000_000} /dev/zero | tr '\\0' 'x' | fold -w 99; echo; echo the end; sleep 30`, run_in_background: true }, ctx(jobs));
    const said = await bashOutput.run({ job_id: last(jobs), until: "the end", wait: 20 }, ctx(jobs));
    const file = /in (\S+): read/.exec(said)![1]!;
    expect(said).toContain("the newest part is in");
    expect(said).toContain("the end");
    expect(statSync(file).size).toBeLessThan(LOG_MOST / 2);
    await killShell.run({ job_id: last(jobs) }, ctx(jobs));
  }, 30_000);

  test.if(POSIX)("a command's saved output stops growing at the limit, and its end is still given", async () => {
    const r = await run(["bash", "-c", `head -c ${FILE_MOST + 9_000_000} /dev/zero | tr '\\0' 'x'; echo the end`], { cwd: dir, signal: new AbortController().signal, timeoutMs: 25_000 });
    expect(r.fileCut).toBe(true);
    expect(statSync(r.file!).size).toBeLessThan(FILE_MOST + 2_000_000);
    expect(r.output.trimEnd().endsWith("the end")).toBe(true);
    rmSync(r.file!, { force: true });
  }, 30_000);
});

const WRITTEN_WHILE_CUT = 65_536;
const STILL_RUNNING = /\n?\[job\d+: still running\]\n?/g;

describe("nothing is lost in silence", () => {
  test.if(POSIX)("a program that prints a lot and ends while the engine is busy: its end is given, and what is not given is counted, but for what it wrote in the instant its file was cut", async () => {
    for (const PRINTED of [40_000_000, 90_000_000]) {
      const jobs = newJobs();
      await bash.run({ command: `head -c ${PRINTED} /dev/zero | tr '\\0' 'x'; echo the end`, run_in_background: true }, ctx(jobs));
      Bun.sleepSync(1_500);
      await until(() => jobs.list().at(-1)!.status !== "running", 20_000);
      const r = jobs.read(last(jobs))!;
      expect(r.output.endsWith("xthe end\n")).toBe(true);
      const unaccounted = PRINTED + "the end\n".length - r.skipped - r.output.length;
      expect(unaccounted).toBeGreaterThanOrEqual(0);
      expect(unaccounted).toBeLessThan(WRITTEN_WHILE_CUT);
    }
  }, 30_000);

  test("reading that starts inside a letter loses that letter only", () => {
    const text = "日本語 text\nnext ✓\n";
    for (const cut of [1, 2]) {
      const reader = new OutputText(true);
      expect(reader.push(Buffer.from(text).subarray(cut)) + reader.end()).toBe(text.slice(1));
    }
  });

  test("the marks programs send to a terminal are not shown as text", () => {
    expect(cleanOutput("a\x1b[>4;mb\x1b[<uc\x1b[=0cd\x1bP+q544e\x1b\\e\x1b7f\x1b(Bg\x1b[?2004hh")).toBe("abcdefgh");
  });

  test.if(POSIX)("many lines go in as one paste when the program asks for that, and as typing when it does not", async () => {
    const jobs = newJobs(), c = ctx(jobs);
    const received = async (asks: string): Promise<string> => {
      await bash.run({ command: `${asks} stty raw -echo; echo ready; cat -v`, interactive: true }, c);
      await bashOutput.run({ job_id: last(jobs), until: "ready" }, c);
      let got = await bashInput.run({ job_id: last(jobs), text: "a\nb" }, c);
      const whole = (): string => got.replace(STILL_RUNNING, "");
      while (!whole().includes("^M")) got += await bashOutput.run({ job_id: last(jobs), wait: 1 }, c);
      return whole();
    };
    expect(await received("printf '\\033[?2004h';")).toStartWith("^[[200~a\nb^[[201~^M");
    expect(await received("")).toStartWith("a\nb^M");
  }, 20_000);
});

describe("the screen of a program that draws", () => {
  const shown = (text: string, columns = 20, rows = 5): Screen => { const s = new Screen(columns, rows); s.write(text); return s; };

  test("moving, erasing, inserting and scrolling end in what a person would see", () => {
    expect(shown("one\r\ntwo\r\nthree\x1b[2A\rONE").text()).toBe("ONE\ntwo\nthree");
    expect(shown("hello world\x1b[1;6H\x1b[K").text()).toBe("hello");
    expect(shown("abcdef\x1b[1;3H\x1b[2P\x1b[1@").text()).toBe("ab ef");
    expect(shown("1\r\n2\r\n3\r\n4\r\n5\r\n6").text()).toBe("2\n3\n4\n5\n6");
    expect(shown("a\r\nb\r\nc\r\nd\x1b[2;3r\x1b[3;1H\nX").text()).toBe("a\nc\nX\nd");
    expect(shown("a\r\nb\r\nc\x1b[2;1H\x1b[L").text()).toBe("a\n\nb\nc");
    expect(shown("\x1b(0lqk\x1b(B lqk").text()).toBe("┌─┐ lqk");
    expect(shown("日本語", 5, 3).text()).toBe("日本\n語");
    expect(shown("e\u0301a").text()).toBe("e\u0301a");
  });

  test("the second screen covers the first and gives it back", () => {
    const s = shown("before\x1b[?1049h\x1b[2J\x1b[Hmenu");
    expect([s.full, s.text()]).toEqual([true, "menu"]);
    s.write("\x1b[?1049l after");
    expect([s.full, s.text()]).toEqual([false, "before after"]);
  });

  test("each of the two screens keeps its own remembered place of the cursor", () => {
    expect(shown("top\r\nhere\x1b[?1049h\x1b[5;5H\x1b7\x1b[?1049l after").text()).toBe("top\nhere after");
    expect(shown("top\r\nhere\x1b7\x1b[?1049h\x1b[5;5H\x1b7\x1b[?1049l\r\nlow\x1b8 kept").text()).toBe("top\nhere kept\nlow");
    expect(shown("top\r\nhere\x1b7\x1b[?1049h\x1b8menu").text()).toBe("menu");
  });

  test("it answers what a program asks, with the true place of the cursor, also when the question is cut in two", () => {
    const s = new Screen(80, 24);
    expect(s.write("abc\x1b[6")).toBe("");
    expect(s.write("ndef\x1b[c")).toBe("\x1b[1;4R\x1b[?1;2c");
    expect(s.write("\x1b[18t\x1b[5n\x1b[?2026$p")).toBe("\x1b[8;24;80t\x1b[0n\x1b[?2026;0$y");
    expect(s.write("plain \x1b[31mred\x1b[0m \x1b]0;title\x07")).toBe("");
    expect(s.text()).toBe("abcdefplain red");
  });

  test("any bytes at all leave it standing", () => {
    const s = new Screen(10, 4);
    let seed = 7;
    const next = (most: number): number => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % most;
    for (let n = 0; n < 4_000; n++) s.write(`\x1b[${next(40)};${next(40)}${"ABCDEFGHJKLMPSTXr@fdsu"[next(22)]}${"xy\n\r\t\b日"[next(7)]}`);
    expect(s.text().split("\n").length).toBeLessThanOrEqual(4);
    expect(s.cursor.row).toBeWithin(1, 5);
    expect(s.cursor.column).toBeWithin(1, 11);
  });
});

describe("keys by name", () => {
  test("as a terminal sends them", () => {
    const keys = { enter: "\r", up: "\x1b[A", "shift+tab": "\x1b[Z", "ctrl+c": "\x03", "Ctrl-C": "\x03", "alt+x": "\x1bx", "ctrl+right": "\x1b[1;5C", pagedown: "\x1b[6~", page_down: "\x1b[6~", f1: "\x1bOP", f5: "\x1b[15~", y: "y", ArrowDown: "\x1b[B" };
    for (const [name, bytes] of Object.entries(keys)) expect([name, keyBytes(name)]).toEqual([name, bytes]);
    expect(keyBytes("up", true)).toBe("\x1bOA");
    for (const unknown of ["", "banana", "ctrl+banana", "hyper+x"]) expect(keyBytes(unknown)).toBeUndefined();
  });

  test.if(POSIX)("the answer comes back with the typing, and a full screen comes as a screen", async () => {
    const jobs = newJobs(), c = ctx(jobs);
    writeFileSync(join(dir, "ask.sh"), "read -p 'Name? ' n; echo \"Hello $n\"; sleep 30\n");
    await bash.run({ command: "bash ask.sh", interactive: true }, c);
    await bashOutput.run({ job_id: last(jobs), until: "Name?" }, c);
    expect(await bashInput.run({ job_id: last(jobs), text: "Budi" }, c)).toContain("Hello Budi");
    expect(await bashInput.run({ job_id: last(jobs), keys: ["banana"] }, c)).toContain("nothing was typed");
    expect(await bashInput.run({ job_id: last(jobs), keys: ["ctrl+c"] }, c)).toContain("failed");
    writeFileSync(join(dir, "draw.sh"), "printf '\\033[?1049h\\033[2J\\033[3;5Hchoose'; read -rsn3 k; printf '\\033[2J\\033[1;1H'; [ \"$k\" = $'\\033[B' ] && echo went down; sleep 30\n");
    await bash.run({ command: "bash draw.sh", interactive: true }, c);
    expect(await bashOutput.run({ job_id: last(jobs), until: "choose" }, c)).toBe(`\n\n    choose\n[${last(jobs)}: still running; this is its screen, the cursor is at line 3, column 11]`);
    expect(await bashInput.run({ job_id: last(jobs), keys: ["down"] }, c)).toStartWith("went down\n[");
  }, 20_000);
});

describe("everything a command started", () => {
  test.if(POSIX)("ends with it, also what moved to a group of its own", async () => {
    const jobs = newJobs(), pidFile = join(dir, "moved.pid");
    const move = `${JSON.stringify(process.execPath)} -e 'const c = require("node:child_process").spawn("sleep", ["300"], { detached: true, stdio: "ignore" }); require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); setInterval(() => {}, 1000)'`;
    await bash.run({ command: move, run_in_background: true }, ctx(jobs));
    await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "");
    const moved = Number(readFileSync(pidFile, "utf8"));
    expect(alive(moved)).toBe(true);
    await killShell.run({ job_id: last(jobs) }, ctx(jobs));
    await until(() => !alive(moved));
  }, 20_000);

  test.if(POSIX)("a number now worn by another program is left alone", async () => {
    const stranger = spawn("sleep", ["300"], { detached: true, stdio: "ignore" }), gone = spawn("sleep", ["300"], { detached: true, stdio: "ignore" });
    const worn: Process = { ...processTable().find((p) => p.pid === stranger.pid)!, start: "another time" };
    killFamily(gone, [worn]);
    await until(() => !alive(gone.pid!));
    expect(alive(stranger.pid!)).toBe(true);
    killFamily(stranger);
    await until(() => !alive(stranger.pid!));
  });

  test("a family is the group and every descendant, never a stranger", () => {
    const p = (pid: number, parent: number, group: number): Process => ({ pid, parent, group, start: "s", state: "S", cpuMs: 0, memory: 0 });
    expect(familyOf(10, [p(12, 11, 12), p(11, 10, 10), p(10, 1, 10), p(20, 1, 10), p(30, 1, 30)]).map((x) => x.pid).sort()).toEqual([10, 11, 12, 20]);
  });

  test("the table macOS prints is read", () => {
    expect(readMacTable("  501     1   501  2048   1:02.50 Mon Dec 28 20:00:00 2026    \n bad line\n")).toEqual([{ pid: 501, parent: 1, group: 501, memory: 2_097_152, cpuMs: 62_500, start: "Mon Dec 28 20:00:00 2026", state: "" }]);
  });

  test("Windows says when a program started, and nothing for one that ended", () => {
    expect(windowsStart(5, () => ({ times: () => ({ started: 99n, ended: 0n }) }))).toBe("99");
    expect(windowsStart(5, () => ({ times: () => ({ started: 99n, ended: 120n }) }))).toBeUndefined();
    expect(windowsStart(5, () => ({ times: () => undefined }))).toBeUndefined();
  });

  test("this program's own start is known on every system", () => {
    expect(processStart(process.pid)).toBeTruthy();
    expect(processStart(process.pid)).toBe(processStart(process.pid)!);
  });

  test.if(process.platform === "linux")("a silent job says whether it works or waits", async () => {
    const jobs = newJobs(), c = ctx(jobs);
    await bash.run({ command: "while :; do :; done", run_in_background: true }, c);
    expect(await bashOutput.run({ job_id: last(jobs), wait: 1 }, c)).toContain("still running, working (");
    await bash.run({ command: "sleep 30", run_in_background: true }, c);
    expect(await bashOutput.run({ job_id: last(jobs), wait: 1 }, c)).toContain("still running, idle since you last looked (");
  }, 20_000);
});

test("find with -delete is asked about when it says to skip a folder", () => {
  expect(riskOf("Bash", { command: "find . -path ./keep -prune -o -type f -delete" }, dir)?.key).toBe("risk:delete-pruned");
  expect(riskOf("Bash", { command: "find . -name '*.tmp' -delete" }, dir)).toBeUndefined();
  expect(riskOf("Bash", { command: "find . -name dist -prune -print" }, dir)).toBeUndefined();
});
