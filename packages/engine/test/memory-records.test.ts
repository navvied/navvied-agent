import { describe, expect, test } from "bun:test";
import { checkRecord, fromLines, mergeTwin, twinOf, parseRecords, printRecords, recordText, type MemoryRecord } from "../src/memory-records.ts";

const FILE = `# What navvied remembers

## Tests run with bun test
- kind: note
- tags: build, test
- evidence: package.json:12
- author: the person, 2026-12-23
- status: active
- id: r07f3a

Run the whole suite with \`bun test\`; one file with \`bun test path\`.

## The person writes in Indonesian
- kind: user
- author: the person, 2026-12-20
- status: active
- id: r_1b2c

Answer in short Indonesian.
`;

const rec = (over: Partial<MemoryRecord> = {}): MemoryRecord => ({ id: "rnew01", title: "Deploys need the word", body: "Production changes only after an explicit yes.", kind: "note", tags: [], status: "active", ...over });

describe("a record file", () => {
  test("is read into records with every field", () => {
    const f = parseRecords(FILE);
    expect(f.records.map((r) => r.title)).toEqual(["Tests run with bun test", "The person writes in Indonesian"]);
    expect(f.records[0]).toMatchObject({ id: "r07f3a", kind: "note", tags: ["build", "test"], evidence: "package.json:12", author: "the person, 2026-12-23", status: "active", body: "Run the whole suite with `bun test`; one file with `bun test path`." });
    expect(f.records[1]!.kind).toBe("user");
  });

  test("a file a person edited is written back byte for byte when nothing changed", () => {
    const odd = FILE.replace("- kind: note", "-   kind:   note").replace("Answer in short Indonesian.", "Answer in short Indonesian.\n\n\n");
    expect(printRecords(parseRecords(odd))).toBe(odd);
  });

  test("a changed record is written in the one format; the others keep their text", () => {
    const f = parseRecords(FILE.replace("- kind: note", "-   kind:   note"));
    f.records[1] = { ...f.records[1]!, body: "Answer in short, plain Indonesian." };
    const out = printRecords(f);
    expect(out).toContain("-   kind:   note");
    expect(out).toContain("Answer in short, plain Indonesian.");
    expect(parseRecords(out).records[1]!.body).toBe("Answer in short, plain Indonesian.");
  });

  test("a new record prints in the one format and reads back the same", () => {
    const r = rec({ tags: ["deploy"], evidence: "message 4", author: "the person, 2026-12-23" });
    expect(parseRecords(`# x\n\n${recordText(r)}`).records[0]).toEqual(r);
  });
});

describe("what the memory tool refuses", () => {
  test("a record without a title or a body", () => {
    expect(checkRecord(rec({ title: " " }))).toContain("title");
    expect(checkRecord(rec({ body: "" }))).toContain("body");
  });
  test("a model's record that is a list or several paragraphs is refused, in plain words", () => {
    for (const body of ["Deploys need a yes.\n\nTests run with bun test.", "- Uses a Mac\n- Deploys Fridays", "* Uses a Mac\n* Deploys Fridays", "1. Uses a Mac\n2. Deploys Fridays", "Facts:\n- Uses a Mac\n- Deploys Fridays"]) {
      expect([body, checkRecord(rec({ body, author: "navvied, 2026-12-26" }))]).toEqual([body, "Keep one fact per record: write the second fact as a record of its own."]);
    }
  });
  test("prose of several sentences in any language is one record; only the shape of a record is checked, never its words", () => {
    for (const body of ["Uses a Mac. Deploys Fridays.", "The server listens on port 8080. It restarts when a file changes.", "Pakai Mac. Deploy tiap hari Jumat.", "Der Server läuft auf Port 8080. Er startet neu, wenn sich eine Datei ändert.", "El servidor usa el puerto 8080. Se reinicia solo.", "Le serveur écoute le port 8080. Il redémarre seul.", "服务器监听 8080 端口。修改文件后会自动重启。", "サーバーは8080番ポートです。変更すると再起動します。", "Use pnpm, e.g. pnpm install.", "Version 1.2.3 is the last release."]) {
      expect([body, checkRecord(rec({ body, author: "navvied, 2026-12-26" }))]).toEqual([body, undefined]);
    }
  });
  test("the person's own words are never refused, whatever their shape", () => {
    expect(checkRecord(rec({ body: "- Uses a Mac\n- Deploys Fridays", author: "the person, 2026-12-26" }))).toBeUndefined();
    expect(checkRecord(rec({ body: "Deploys need a yes.\n\nTests run with bun test.", author: "the person, 2026-12-26" }))).toBeUndefined();
  });
  test("a soul or a skill is written in paragraphs and is not held to one fact", () => {
    expect(checkRecord(rec({ kind: "soul", body: "Speak like a pirate.\n\nKeep answers short.", author: "navvied, 2026-12-26" }))).toBeUndefined();
    expect(checkRecord(rec({ kind: "skill", body: "- Open the release page\n- Write the notes", author: "navvied, 2026-12-26" }))).toBeUndefined();
  });
  test("a duplicate, by title or by nearly the same words, but not itself or a retired one", () => {
    const have = [rec({ id: "r_old1" })];
    expect(twinOf(rec({ id: "r_x", title: "deploys need the word" }), have)?.id).toBe("r_old1");
    expect(twinOf(rec({ id: "r_y", title: "Other", body: "production changes only after an explicit yes" }), have)?.id).toBe("r_old1");
    expect(twinOf(rec({ id: "r_old1", body: "Production changes only after an explicit written yes." }), have)).toBeUndefined();
    expect(twinOf(rec({ id: "r_z" }), [rec({ id: "r_old2", status: "retired" })])).toBeUndefined();
  });
  test("the person's newer words win over a model's richer record, never over the person's own fuller words; a model's repeat never replaces the person's words", () => {
    const mine = rec({ body: "Deploys go out on Fridays from the release branch after the checks.", author: "navvied, 2026-12-20" });
    const theirs = rec({ id: "rnew02", body: "Deploys go out on Fridays.", author: "the person, 2026-12-24" });
    expect(mergeTwin(mine, theirs)).toMatchObject({ id: mine.id, body: "Deploys go out on Fridays.", author: "the person, 2026-12-24" });
    const fuller = rec({ body: "Deploys go out on Fridays, only after review is approved.", author: "the person, 2026-12-20" });
    expect(mergeTwin(fuller, rec({ id: "rnew05", body: "Deploys go out on Fridays.", author: "the person, 2026-12-24" }))).toMatchObject({ body: "Deploys go out on Fridays, only after review is approved." });
    const said = rec({ body: "Deploys go out on Fridays.", author: "the person, 2026-12-20" });
    expect(mergeTwin(said, rec({ id: "rnew03", body: "Deploys go out on Fridays from the release branch.", author: "navvied, 2026-12-24" }))).toMatchObject({ body: "Deploys go out on Fridays.", author: "the person, 2026-12-20" });
    expect(mergeTwin(rec({ body: "Deploys go out on Fridays.", author: "navvied, 2026-12-20" }), rec({ id: "rnew04", body: "Deploys go out on Fridays from the release branch.", author: "navvied, 2026-12-24" }))).toMatchObject({ body: "Deploys go out on Fridays from the release branch." });
  });
  test("a good record", () => expect(checkRecord(rec())).toBeUndefined());
});

describe("the old one-line notes", () => {
  test("become records, each line one record, with the date and origin kept", () => {
    const out = fromLines([{ id: "a1b2c3", date: "2026-11-02", text: "The API lives in packages/server.", origin: "self" }, { id: "c3d4e5", date: "2026-11-03", text: "Prefers tabs.", origin: "user" }]);
    expect(out).toEqual([
      { id: "a1b2c3", title: "The API lives in packages/server.", body: "The API lives in packages/server.", kind: "note", tags: [], status: "active", author: "navvied, 2026-11-02" },
      { id: "c3d4e5", title: "Prefers tabs.", body: "Prefers tabs.", kind: "note", tags: [], status: "active", author: "the person, 2026-11-03" },
    ]);
  });
});
