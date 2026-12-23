import { describe, expect, test } from "bun:test";
import { checkRecord, fromLines, twinOf, parseRecords, printRecords, recordText, type MemoryRecord } from "../src/memory-records.ts";

const FILE = `# What navvied remembers

## Tests run with bun test
- kind: note
- tags: build, test
- evidence: package.json:12
- author: the person, 2026-12-23
- status: active
- id: r_7f3a

Run the whole suite with \`bun test\`; one file with \`bun test path\`.

## The person writes in Indonesian
- kind: user
- author: the person, 2026-12-20
- status: active
- id: r_1b2c

Answer in short Indonesian.
`;

const rec = (over: Partial<MemoryRecord> = {}): MemoryRecord => ({ id: "r_new1", title: "Deploys need the word", body: "Production changes only after an explicit yes.", kind: "note", tags: [], status: "active", ...over });

describe("a record file", () => {
  test("is read into records with every field", () => {
    const f = parseRecords(FILE);
    expect(f.records.map((r) => r.title)).toEqual(["Tests run with bun test", "The person writes in Indonesian"]);
    expect(f.records[0]).toMatchObject({ id: "r_7f3a", kind: "note", tags: ["build", "test"], evidence: "package.json:12", author: "the person, 2026-12-23", status: "active", body: "Run the whole suite with `bun test`; one file with `bun test path`." });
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
    expect(checkRecord(rec({ title: " " }), [])).toContain("title");
    expect(checkRecord(rec({ body: "" }), [])).toContain("body");
  });
  test("two facts in one record", () => {
    expect(checkRecord(rec({ body: "Deploys need a yes.\n\nTests run with bun test." }), [])).toContain("one fact");
  });
  test("a duplicate, by title or by nearly the same words, but not itself or a retired one", () => {
    const have = [rec({ id: "r_old1" })];
    expect(twinOf(rec({ id: "r_x", title: "deploys need the word" }), have)?.id).toBe("r_old1");
    expect(twinOf(rec({ id: "r_y", title: "Other", body: "production changes only after an explicit yes" }), have)?.id).toBe("r_old1");
    expect(twinOf(rec({ id: "r_old1", body: "Production changes only after an explicit written yes." }), have)).toBeUndefined();
    expect(twinOf(rec({ id: "r_z" }), [rec({ id: "r_old2", status: "retired" })])).toBeUndefined();
  });
  test("a good record", () => expect(checkRecord(rec(), [])).toBeUndefined());
});

describe("the old one-line notes", () => {
  test("become records, each line one record, with the date and origin kept", () => {
    const out = fromLines([{ id: "a1b2", date: "2026-11-02", text: "The API lives in packages/server.", origin: "self" }, { id: "c3d4", date: "2026-11-03", text: "Prefers tabs.", origin: "user" }]);
    expect(out).toEqual([
      { id: "a1b2", title: "The API lives in packages/server.", body: "The API lives in packages/server.", kind: "note", tags: [], status: "active", author: "navvied, 2026-11-02" },
      { id: "c3d4", title: "Prefers tabs.", body: "Prefers tabs.", kind: "note", tags: [], status: "active", author: "the person, 2026-11-03" },
    ]);
  });
});
