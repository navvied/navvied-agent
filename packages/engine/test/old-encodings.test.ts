import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { oldEncodingOf, writeAs } from "../src/tools/old-encodings.ts";
import { decode, shownText } from "../src/tools/text-file.ts";
import { cleanupAll, prompt, rig } from "./helpers.ts";

afterAll(cleanupAll);

const STORED: readonly (readonly [string, string, string])[] = [
  ["windows-1255", "שלום עולם, זה קובץ בדיקה\n", "f9ece5ed20f2e5eced2c20e6e420f7e5e1f520e1e3e9f7e40a"],
  ["windows-1256", "مرحبا بالعالم، هذا ملف تجريبي\n", "e3d1cdc8c720c8c7e1dac7e1e3a120e5d0c720e3e1dd20caccd1edc8ed0a"],
  ["windows-1257", "Labdien, šis ir tests ar garumzīmēm\n", "4c61626469656e2c20f0697320697220746573747320617220676172756d7aee6de76d0a"],
  ["windows-1257", "Ąžuolas, ėjimas, žemė\n", "c0fe756f6c61732c20eb6a696d61732c20fe656deb0a"],
  ["windows-874", "สวัสดีชาวโลก นี่คือไฟล์ทดสอบ\n", "cac7d1cab4d5aad2c7e2c5a120b9d5e8a4d7cde4bfc5ecb7b4cacdba0a"],
  ["ibm866", "Привет, мир! Это текстовый файл.\n", "8fe0a8a2a5e22c20aca8e021209de2ae20e2a5aae1e2aea2eba920e4a0a9ab2e0a"],
  ["shift_jis", "これは日本語のテキストです。\n設定ファイルを読み込みます\n", "82b182ea82cd93fa967b8cea82cc8365834c8358836782c582b781420a90dd92e8837483408343838b82f093c782dd8d9e82dd82dc82b70a"],
  ["shift_jis", "// 初期化処理\nint main() {}\n", "2f2f208f898afa89bb8f88979d0a696e74206d61696e2829207b7d0a"],
  ["shift_jis", "エラー: ファイルが見つかりません\r\n", "83478389815b3a20837483408343838b82aa8ca982c282a982e882dc82b982f10d0a"],
  ["shift_jis", "日本語\n", "93fa967b8cea0a"],
  ["euc-jp", "これは日本語のテキストです。\n設定ファイルを読み込みます\n", "a4b3a4eca4cfc6fccbdcb8eca4cea5c6a5ada5b9a5c8a4c7a4b9a1a30ac0dfc4eaa5d5a5a1a5a4a5eba4f2c6c9a4dfb9fea4dfa4dea4b90a"],
  ["euc-jp", "# データを保存する\n", "2320a5c7a1bca5bfa4f2caddc2b8a4b9a4eb0a"],
  ["gbk", "你好，世界\n这是一个测试文件\n", "c4e3bac3a3accac0bde70ad5e2cac7d2bbb8f6b2e2cad4cec4bcfe0a"],
  ["gbk", "// 初始化数据库连接\nint x;\n", "2f2f20b3f5cabcbbafcafdbeddbfe2c1acbdd30a696e7420783b0a"],
  ["gbk", "你好\n", "c4e3bac30a"],
  ["gbk", "用户名和密码不正确\n", "d3c3bba7c3fbbacdc3dcc2ebb2bbd5fdc8b70a"],
  ["big5", "這是一個測試檔案，請不要刪除。\n", "b36fac4fa440add3b4fab8d5c0c9aed7a141bdd0a4a3ad6ea752b0a3a1430a"],
  ["big5", "# 設定使用者的名稱\n", "2320b35da977a8cfa5ceaaccaabaa657bad90a"],
  ["big5", "你好，世界\n", "a741a66ea141a540acc90a"],
  ["euc-kr", "안녕하세요. 이것은 한국어 텍스트 파일입니다.\n", "bec8b3e7c7cfbcbcbfe42e20c0ccb0cdc0ba20c7d1b1b9beee20c5d8bdbac6ae20c6c4c0cfc0d4b4cfb4d92e0a"],
  ["euc-kr", "// 사용자 이름을 입력하세요\nint x;\n", "2f2f20bbe7bfebc0da20c0ccb8a7c0bb20c0d4b7c2c7cfbcbcbfe40a696e7420783b0a"],
  ["windows-1252", "café crème\n", "636166e9206372e86d650a"],
  ["windows-1252", "Größe der Datei\nÜbersicht\n", "4772f6df65206465722044617465690adc62657273696368740a"],
  ["windows-1252", "El niño comió una manzana — año 2020\n", "456c206e69f16f20636f6d69f320756e61206d616e7a616e6120972061f16f20323032300a"],
  ["windows-1252", "“quoted” text’s here\n", "9371756f746564942074657874927320686572650a"],
  ["windows-1252", "Prix : 20 €\n", "50726978203a20323020800a"],
  ["windows-1252", "© 1998 Example\n", "a92031393938204578616d706c650a"],
  ["windows-1250", "Zażółć gęślą jaźń\n", "5a61bff3b3e62067ea9c6cb9206a619ff10a"],
  ["windows-1250", "Příliš žluťoučký kůň\n", "50f8ed6c699a209e6c759d6f75e86bfd206bf9f20a"],
  ["windows-1250", "Az őrült tűz\n", "417a20f572fc6c742074fb7a0a"],
  ["windows-1251", "Привет, мир! Это текстовый файл.\n", "cff0e8e2e5f22c20ece8f02120ddf2ee20f2e5eaf1f2eee2fbe920f4e0e9eb2e0a"],
  ["windows-1251", "ОШИБКА: ФАЙЛ НЕ НАЙДЕН\n", "ced8c8c1cac03a20d4c0c9cb20cdc520cdc0c9c4c5cd0a"],
  ["windows-1251", "// Инициализация\nint x;\n", "2f2f20c8ede8f6e8e0ebe8e7e0f6e8ff0a696e7420783b0a"],
  ["koi8-r", "Привет, мир! Это текстовый файл.\n", "f0d2c9d7c5d42c20cdc9d22120fcd4cf20d4c5cbd3d4cfd7d9ca20c6c1cacc2e0a"],
  ["koi8-r", "ОШИБКА: ФАЙЛ НЕ НАЙДЕН\n", "effbe9e2ebe13a20e6e1eaec20eee520eee1eae4e5ee0a"],
  ["windows-1253", "Καλημέρα κόσμε, αυτό είναι ένα αρχείο\n", "cae1ebe7ecddf1e120eafcf3ece52c20e1f5f4fc20e5dfede1e920ddede120e1f1f7e5dfef0a"],
  ["windows-1254", "Türkçe dosya için güncelleme yapıldı, değişiklik şart\n", "54fc726be76520646f7379612069e7696e2067fc6e63656c6c656d6520796170fd6c64fd2c206465f069fe696b6c696b20fe6172740a"],
];

describe("text in the encodings of before Unicode", () => {
  for (const [name, text, hex] of STORED) test(`${name}: ${text.trim().split("\n")[0]}`, () => {
    const bytes = Buffer.from(hex, "hex");
    expect({ name: oldEncodingOf(bytes), text: shownText(bytes) }).toEqual({ name: name as "gbk", text: text.replace(/\r\n/g, "\n") });
    expect(writeAs(text, name as "gbk")).toEqual(bytes);
  });

  test("a UTF-8 file with one broken byte stays a UTF-8 file, and is not changed", () => {
    const bytes = Buffer.concat([Buffer.from("caf\u00e9 cr\u00e8me br\u00fbl\u00e9e "), Buffer.from([0xe9]), Buffer.from("\n")]);
    expect(shownText(bytes)).toContain("caf\u00e9 cr\u00e8me");
    expect(decode(bytes)).toHaveProperty("error");
  });

  test("bytes that are no text in any of them are not taken for one", () => {
    for (let seed = 1; seed <= 200; seed++) {
      let x = seed * 7919;
      const bytes = Uint8Array.from({ length: 400 }, () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return ((x >> 12) % 255) + 1; });
      expect(oldEncodingOf(bytes)).toBeUndefined();
    }
  });
});

describe("the tools on such a file", () => {
  const run = async (name: string, hex: string, ...calls: [string, Record<string, unknown>][]) => {
    const outs: string[] = [], left = [...calls];
    const r = rig((q) => { const last = q.messages.at(-1)!; if (last.role === "tool") outs.push(String(last.content)); const c = left.shift(); return c ? { calls: [{ name: c[0], args: c[1] }] } : { text: "ok" }; });
    const path = join(r.dir, name);
    writeFileSync(path, Buffer.from(hex, "hex"));
    await r.turn(prompt("go", { mode: "bypass" }));
    return { outs, bytes: readFileSync(path), path, dir: r.dir };
  };
  const [, , japanese] = STORED.find(([, t]) => t.startsWith("\u30a8"))!, [, , french] = STORED.find(([, t]) => t.startsWith("caf"))!;

  test("it is read as it was written, says how it is stored, and a change keeps every other byte, line ends too", async () => {
    const r = await run("a.txt", japanese, ["Read", { file_path: "a.txt" }], ["Edit", { file_path: "a.txt", old_string: "\u30d5\u30a1\u30a4\u30eb", new_string: "\u8a2d\u5b9a" }]);
    expect(r.outs[0]).toContain("\u30d5\u30a1\u30a4\u30eb");
    expect(r.outs[0]).toContain("[stored as Shift JIS: a change keeps it]");
    expect(r.bytes.toString("hex")).toBe(japanese.replace("83748340834383 8b".replace(" ", ""), "90dd92e8"));
  });

  test("a letter it has no place for is named, and nothing is changed", async () => {
    const r = await run("a.txt", french, ["Read", { file_path: "a.txt" }], ["Edit", { file_path: "a.txt", old_string: "caf\u00e9", new_string: "\u4f60\u597d" }]);
    expect(r.outs[1]).toContain("\u4f60 \u597d cannot be written in Windows-1252");
    expect(r.bytes.toString("hex")).toBe(french);
  });

  test("Write keeps it too", async () => {
    const w = await run("a.txt", french, ["Read", { file_path: "a.txt" }], ["Write", { file_path: "a.txt", content: "th\u00e9\n" }]);
    expect(w.bytes.toString("hex")).toBe("7468e90a");
  });

  test("a search finds words in it, and shows them as written", async () => {
    const r = await run("a.txt", japanese, ["Grep", { pattern: "\u30d5\u30a1\u30a4\u30eb" }]);
    expect(r.outs[0]).toContain(`a.txt:1:${STORED.find(([, t]) => t.startsWith("\u30a8"))![1].trim()}`);
  });

  test("a file too large to hold whole is read in it as well", async () => {
    const line = Buffer.from(japanese, "hex"), many = Buffer.concat(Array.from({ length: Math.ceil(5_100_000 / line.length) }, () => line));
    const r = await run("big.txt", many.toString("hex"), ["Read", { file_path: "big.txt", offset: 40_000, limit: 2 }]);
    expect(r.outs[0]!.split("\n").slice(0, 2)).toEqual([" 40000\t", " 40001\t"].map((n) => `${n}${STORED.find(([, t]) => t.startsWith("\u30a8"))![1].trim()}`));
  });
});
