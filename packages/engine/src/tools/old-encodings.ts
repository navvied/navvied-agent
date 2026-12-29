export const OLD_ENCODINGS = {
  shift_jis: "Shift JIS", "euc-jp": "EUC-JP", gbk: "GBK", big5: "Big5", "euc-kr": "EUC-KR",
  "windows-1252": "Windows-1252", "windows-1250": "Windows-1250", "windows-1251": "Windows-1251", "koi8-r": "KOI8-R", "windows-1253": "Windows-1253", "windows-1254": "Windows-1254",
  "windows-1255": "Windows-1255", "windows-1256": "Windows-1256", "windows-1257": "Windows-1257", "windows-874": "Windows-874", ibm866: "IBM866",
} as const;
export type OldEncoding = keyof typeof OLD_ENCODINGS;

type Pair = (lead: number, trail: number) => boolean;
const CHINESE = "的一是不了在人有我他这中大来上国个到说们为子和你地出道也时年得就那要下以生会自着去之过家学对可她里后小么心多天而能好都然没日于起还发成事只作当想看文无开手用主行方又如前所本见经头面公同三已老从动两长知民样现分将外但身些与高意进把法此实回二理美点月明其种声全工己话儿者向情部正名定女问力机给等几很业最间新什打便位因重被走电四第门相次东政海口使教西再平真听世气信北少关并内加化由却代军产入先山五太水万市眼体别处总才场师书比住员九笑性通目华报立马命张活难神数件安表原车白应路期叫死常提感金何更反合放做系计或司利受光王果亲界及今京务制解各任至清物台象记边共风战干接它许八特觉望直服毛林题建南度统色字请交爱让认算论百吃义科怎元社术结六功指思非流每青管夫连远资队跟带花快条院变联";
const TAIWANESE = "的一是不了在人有我他這中大來上國個到說們為子和你地出道也時年得就那要下以生會自著去之過家學對可她里後小麼心多天而能好都然沒日於起還發成事只作當想看文無開手用主行方又如前所本見經頭面公同三已老從動兩長知民樣現分將外但身些與高意進把法此實回二理美點月明其種聲全工己話兒者向情部正名定女問力機給等幾很業最間新什打便位因重被走電四第門相次東政海口使教西再平真聽世氣信北少關並內加化由卻代軍產入先山五太水萬市眼體別處總才場師書比住員九笑性通目華報立馬命張活難神數件安表原車白應路期叫死常提感金何更反合放做系計或司利受光王果親界及今京務制解各任至清物台象記邊共風戰接它許八特覺望直服毛林題建南度統色字請交愛讓認算論百吃義科怎元社術結六功指思非流每青管夫連遠資隊跟帶花快條院變聯";
const JAPANESE = /^[ぁ-んァ-ヶー、。「」日本語年月人大中名前設定入出力表示時分処理初期化変更追加削除保存読込書確認使用者番号件数画面終了開始]$/;
const KOREAN = "이다는의에을를가한고하지은서도로사기리아나대자그있정인스어일해시부제보수구전주원으니과게라우안장상만국할들했면조여당성신경동공것세위비유트적선연무회중모미관진반생문화계실방개된심했요거내마오소와용입력명류록름파데출값번호";
const LATIN = "éèàçêùâîôûëïœæüößäñóíáúãõåøì’‘“”–—…«»°€£§©®·ÉÈÀÇÊÜÖÄÑÓÍÁÚÅØÃÕÂ¿¡";
const EASTERN = "ąćęłńóśźżčďěňřšťůžýáíéúôäľőűöüăâîșţşđ„”–ĄĆĘŁŃÓŚŹŻČŘŠŽÝÁÍÉÚŐŰÖÜĂÂÎŞŢĐ";
const TURKISH = "ğışçöüĞİŞÇÖÜâî";
const BALTIC = "āčēģīķļņšūžąęėįųõäöüĀČĒĢĪĶĻŅŠŪŽĄĘĖĮŲÕÄÖÜ„“”–";
const HEBREW = "אבהוילמנרשתםן", ARABIC = "اليةنمرتبودسعهفك،", THAI = "านรอกเงมยลวดทสะปี่้ัิ์";
const CYRILLIC = "оеаинтсрвлк", GREEK = "αοιετσνηυρπκμλωάέίόήύώς";

const among = (letters: string): ((c: string) => boolean) => { const held = new Set(letters); return (c) => held.has(c); };
const LATIN_THAT_IS_HUNGARIAN = /^(?=[^]*[õû])[^ãäàèêôç]*$/;
const GREEK_WITH_NO_ACCENT = /^(?=[^]*[α-ω])[^άέήίόύώΆΈΉΊΌΎΏ]*$/;
const TURKISH_THAT_IS_BALTIC = /(?<!\p{L})ğ/u;
interface Kind { often: (c: string) => boolean; usual?: Pair; letters?: RegExp; strange?: RegExp }
const KINDS: Readonly<Record<OldEncoding, Kind>> = {
  shift_jis: { often: (c) => JAPANESE.test(c), usual: (l) => l >= 0x81 && l <= 0x97 },
  "euc-jp": { often: (c) => JAPANESE.test(c), usual: (l) => l === 0xa1 || (l >= 0xa3 && l <= 0xa5) || (l >= 0xb0 && l <= 0xcf) },
  gbk: { often: among(`${CHINESE}，。、：；！？（）“”`), usual: (l, t) => t >= 0xa1 && (l === 0xa1 || l === 0xa3 || (l >= 0xb0 && l <= 0xd7)) },
  big5: { often: among(`${TAIWANESE}，。、：；！？（）「」`), usual: (l) => l >= 0xa1 && l <= 0xc6 },
  "euc-kr": { often: among(KOREAN), usual: (l, t) => t >= 0xa1 && l >= 0xb0 && l <= 0xc8 },
  "windows-1252": { often: among(LATIN), strange: LATIN_THAT_IS_HUNGARIAN },
  "windows-1250": { often: among(EASTERN) },
  "windows-1251": { often: among(CYRILLIC + CYRILLIC.toUpperCase()), letters: /[\u0400-\u04ff]/ },
  "koi8-r": { often: among(CYRILLIC + CYRILLIC.toUpperCase()), letters: /[\u0400-\u04ff]/ },
  "windows-1253": { often: among(GREEK + GREEK.toUpperCase()), letters: /[\u0370-\u03ff]/, strange: GREEK_WITH_NO_ACCENT },
  "windows-1254": { often: among(TURKISH), strange: TURKISH_THAT_IS_BALTIC },
  "windows-1255": { often: among(HEBREW), letters: /[\u0590-\u05ff]/ },
  "windows-1256": { often: among(ARABIC), letters: /[\u0600-\u06ff]/ },
  "windows-1257": { often: among(BALTIC) },
  "windows-874": { often: among(THAI), letters: /[\u0e00-\u0e7f]/ },
  ibm866: { often: among(CYRILLIC + CYRILLIC.toUpperCase()), letters: /[\u0400-\u04ff]/ },
};
const NAMES = Object.keys(OLD_ENCODINGS) as OldEncoding[];
const SAMPLE_BYTES = 65_536;
const CASE_TURNS = /\p{Ll}\p{Lu}/gu;
const CONTROL = /[\u0000-\u0008\u000e-\u001a\u001c-\u001f\u007f-\u009f]/;
const NOT_WRITTEN_WITH: Partial<Record<OldEncoding, (lead: number) => boolean>> = { shift_jis: (l) => l === 0xed || l === 0xee, big5: (l) => l < 0xa1 };
const LAST_PLACE_COUNTS = new Set("═╞╡╪十卅");
const RUNS = /[^\u0000-\u007f]{3,}/g;
const MIXED = /[a-z](?=[^\u0000-\u007f])|(?<=[^\u0000-\u007f])[a-z]/gi;
const LEAST_LIKELY = 0.3;
const STRANGE_COST = 0.2;

const tables = new Map<OldEncoding, ReadonlyMap<string, readonly number[]>>();
function bytesFor(name: OldEncoding): ReadonlyMap<string, readonly number[]> {
  const made = tables.get(name);
  if (made) return made;
  const table = new Map<string, readonly number[]>(), decoder = new TextDecoder(name as "utf-8", { fatal: true });
  const add = (...bytes: number[]): boolean => {
    let c: string;
    try { c = decoder.decode(new Uint8Array(bytes)); } catch { return false; }
    if ([...c].length !== 1) return false;
    if (!table.has(c) || LAST_PLACE_COUNTS.has(c)) table.set(c, bytes);
    return true;
  };
  for (let lead = 0x80; lead <= 0xff; lead++) {
    if (add(lead) || !KINDS[name].usual || NOT_WRITTEN_WITH[name]?.(lead)) continue;
    for (let trail = 0x40; trail <= 0xfe; trail++) add(lead, trail);
  }
  tables.set(name, table);
  return table;
}

function sampleOf(bytes: Uint8Array): Uint8Array {
  const lines: Uint8Array[] = [];
  let size = 0;
  for (let from = 0; from < bytes.length && size < SAMPLE_BYTES;) {
    const end = bytes.indexOf(0x0a, from), to = end < 0 ? bytes.length : end + 1, line = bytes.subarray(from, to);
    if (line.some((b) => b >= 0x80)) { lines.push(line); size += line.length; }
    from = to;
  }
  return Buffer.concat(lines);
}

export function readAs(bytes: Uint8Array, name: OldEncoding): string | undefined {
  try { const text = new TextDecoder(name as "utf-8", { fatal: true }).decode(bytes); return CONTROL.test(text) ? undefined : text; } catch { return undefined; }
}

function likeness(sample: Uint8Array, name: OldEncoding): number {
  const text = readAs(sample, name), kind = KINDS[name];
  if (!text) return 0;
  const high = [...text].filter((c) => c > "\u007f" && c <= "\uffff"), often = high.filter(kind.often).length / high.length;
  if (kind.usual) { const table = bytesFor(name); return (often + high.filter((c) => { const b = table.get(c); return b?.length === 2 && kind.usual!(b[0]!, b[1]!); }).length / high.length) / 2; }
  const share = (found: number): number => found / high.length, turns = share(text.match(CASE_TURNS)?.length ?? 0) + (kind.strange?.test(text) ? STRANGE_COST : 0);
  if (kind.letters) return Math.max(0, (often + share(high.filter((c) => kind.letters!.test(c)).length)) / 2 - turns - share(text.match(MIXED)?.length ?? 0));
  return Math.max(0, often - turns - share((text.match(RUNS) ?? []).join("").length));
}

export function oldEncodingOf(bytes: Uint8Array): OldEncoding | undefined {
  const sample = sampleOf(bytes);
  const likely = NAMES.map((name) => ({ name, score: likeness(sample, name) })).filter((x) => x.score >= LEAST_LIKELY).sort((a, b) => b.score - a.score);
  return likely.find(({ name }) => readAs(bytes, name) !== undefined)?.name;
}

export function writeAs(text: string, name: OldEncoding): Buffer | { cannot: string[] } {
  const table = bytesFor(name), out = Buffer.alloc(text.length * 2), cannot = new Set<string>();
  let at = 0;
  for (const c of text) {
    if (c <= "\u007f") { out[at++] = c.charCodeAt(0); continue; }
    const bytes = table.get(c);
    if (bytes) for (const b of bytes) out[at++] = b; else cannot.add(c);
  }
  return cannot.size ? { cannot: [...cannot] } : out.subarray(0, at);
}
