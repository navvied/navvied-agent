import { afterAll, describe, expect, test } from "bun:test";
import { CoveredStream, coverKeys, coverValues, holdsSecret, registerSecrets, secretsIn, secretsNow } from "../src/redact.ts";
import { HOOK_MS, cleanupAll } from "./helpers.ts";
import { FAKE_GITLAB_TOKEN, FAKE_SLACK_WEBHOOK, FAKE_STRIPE_KEY } from "./fake-secrets.ts";

afterAll(cleanupAll, HOOK_MS);
const KEY = "k9Zq-3vXw_7LmPa2Rt8Yc4";

describe("what counts as a secret", () => {
  test("the value of a variable that is named like one, not a short value, not a path, not an ordinary variable", () => {
    const env = { PROVIDER_API_KEY: KEY, MY_TOKEN: "tok-1234567890", DB_PASSWORD: "p@ss w0rd long", SSH_AUTH_SOCK: "/tmp/ssh-abc/agent.1", MONKEY_COUNT: "12345678901", FLAG_SECRET: "1", HOME: "/home/me", PATH: "/usr/bin" };
    const found = secretsNow(env);
    expect(found).toContain(KEY);
    expect(found).toContain("tok-1234567890");
    expect(found).not.toContain("1");
    expect(found).not.toContain("/tmp/ssh-abc/agent.1");
    expect(found).not.toContain("/home/me");
    expect(found).toContain("12345678901");
  });
  test("a name that only says who wrote something is not one", () => {
    expect(secretsNow({ GIT_AUTHOR_NAME: "navvied-builder", XAUTHORITY: "display-cookie" }).filter((v) => v === "navvied-builder" || v === "display-cookie")).toEqual([]);
  });
  test("the keys of the configuration, as the engine registers them", () => {
    registerSecrets(["cfg-key-abcdefgh12345", undefined, "short"]);
    expect(coverKeys("the key is cfg-key-abcdefgh12345 ok")).toBe("the key is •••• ok");
    expect(coverKeys("short stays")).toBe("short stays");
  });
});

const JWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
const KEYS = [JWT, "ak-live-9f8e7d6c5b4a32109f8e", FAKE_STRIPE_KEY, FAKE_GITLAB_TOKEN, "xoxb-123456789012-abcdefABCDEF", "hf_aBcDeFgHiJkLmNoPqRsTuVwXyZ01234567", "npm_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789", "AKIAIOSFODNN7EXAMPL3", "SG.abcdefghijklmnopqrstuv.ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcd", "ya29.a0AfH6SMBx1234567890abcdefghijk"];
const seeded = (n: number, alphabet: string): string => { let x = 7, out = ""; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) % 2147483648; out += alphabet[(x >>> 16) % alphabet.length]; } return out; };
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const PUBLIC = [
  "commit 3f786850e387550fdab836ed7e6dc881de23001b", "integrity sha512-z4PhNX7vuL3xVChQ1m2AB9Yg5AULVxXcg/SpIdNs6c5H0NE8XYXysP+DGNKHfuwvY7kxvUdBeoGlODJ6+SfaPg==",
  "the ThisIsAVeryLongCamelCaseIdentifierName class", "src/components/settings/AccountSettingsPanel2.tsx", "run-the-integration-tests-for-billing-2026",
  "region ASIA_PACIFIC_SOUTHEAST_1", "env npm_package_name=app npm_package_version=1.2.3", "publishable pk_live_51H8abcdefGHIJKLmnop", 'etag W/"5e8c3a9f2b7d4c1e0a6f8b3d2c9e7a1f"',
  '{"next_page_token":"CiAKGjBpNDd2Nmp2Zml2cXRwYjBpOXA5ZHBjZRIBZQ==","cursor":"eyJpZCI6MTIzNDU2fQ"}', "github.com/x/y v1.2.3 h1:4bMtGCyxQqOVuj3Go4gv9Oiq7RYbA6Kmg4hCAMSnkT8=",
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl me@host", "pinned QmXoypizjW3WknFiJnKLwHCnL72vedxjQkDDP1mXWo6uco", "dist/assets/index-8f3a9c2bD4e1.js",
  `<img src="data:image/png;base64,${seeded(600, BASE64)}">`, `request id Zx8Kq2Lm9Vt4Rp7Wn3Ys6Hb1Jc5Fd0Ga8 done`,
  '  "next_page_token": "CiAKGjBpNDd2Nmp2Zml2cXRwYjBpOXA5ZHBjZRIBZQ=="', "token_count: 123456789", "  sync_token: c3luYzoxMjM0NTY3OA==",
];

const MEGABYTE = 1_000_000;

const GROWTH_SIZES = [MEGABYTE / 32, MEGABYTE / 16, MEGABYTE / 8, MEGABYTE / 4];
const LINEAR_EXPONENT = 1;
const QUADRATIC_EXPONENT = 2;
const GROWTH_EXPONENT_MAX = (LINEAR_EXPONENT + QUADRATIC_EXPONENT) / 2;
const GROWTH_TEST_MS = 120_000;
const cpuMs = (): number => { const used = process.cpuUsage(); return (used.user + used.system) / 1000; };
const GROWTH_ROUNDS_LEAST = 3, GROWTH_ROUNDS_MOST = 12;
const MEASURED_LEAST_MS = 100;
const perCallMs = (read: () => unknown): number => { Bun.gc(true); const at = cpuMs(); let calls = 0; do { read(); calls++; } while (cpuMs() - at < MEASURED_LEAST_MS); return (cpuMs() - at) / calls; };
const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const slopeOf = (xs: readonly number[], ys: readonly number[]): number => {
  const mx = mean(xs), my = mean(ys);
  return xs.reduce((sum, x, i) => sum + (x - mx) * (ys[i]! - my), 0) / xs.reduce((sum, x) => sum + (x - mx) ** 2, 0);
};
function growthExponent(make: (size: number) => string, read: (text: string) => unknown): number {
  const texts = GROWTH_SIZES.map(make), least = texts.map(() => Infinity);
  read(texts[0]!);
  let slope = Infinity;
  for (let round = 1; round <= GROWTH_ROUNDS_LEAST || (slope >= GROWTH_EXPONENT_MAX && round <= GROWTH_ROUNDS_MOST); round++) {
    texts.forEach((text, i) => { least[i] = Math.min(least[i]!, perCallMs(() => read(text))); });
    slope = slopeOf(GROWTH_SIZES.map(Math.log), least.map(Math.log));
  }
  return slope;
}
const B48 = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789aBcDeFgHiJkL";

describe("a copy that leaves the computer carries no key", () => {
  test("a key of a known shape is covered and found in what a person typed", () => {
    for (const k of KEYS) {
      expect(coverKeys(`use ${k} now`, []), k).toBe("use •••• now");
      expect(secretsIn(`use ${k} now`), k).toContain(k);
    }
  });
  test("a private key block is covered whole, and so are a chat webhook and the password in an address", () => {
    for (const kind of ["OPENSSH PRIVATE KEY", "PRIVATE KEY", "PGP PRIVATE KEY BLOCK"]) expect(coverKeys(`a\n-----BEGIN ${kind}-----\nlQOYBF0\n-----END ${kind}-----\nb`, [])).toBe("a\n••••\nb");
    expect(coverKeys(FAKE_SLACK_WEBHOOK, [])).toBe("https://hooks.slack.com/services/••••");
    expect(coverKeys("db at postgres://app:Hunter2pass@db.internal:5432/app ok", [])).toBe("db at postgres://app:••••@db.internal:5432/app ok");
  });
  test("words, ids, hashes, cursors, public keys and data stay as they are", () => {
    for (const open of [...PUBLIC, "login/register", "halaman login/daftar", 'type === "password" ? "Show password" : "Hide password"', "DB_PASSWORD=change-me-later1", "my password is Zx9!kQ7mPw2"]) expect(coverKeys(open, []), open.slice(0, 50)).toBe(open);
  });
});

test("the measure of growth tells work that grows with the square from work that grows with the size", () => {
  const work = (steps: number): number => { let sum = 0; for (let i = 0; i < steps; i++) sum = (sum * 31 + i) % 1_000_003; return sum; };
  expect(growthExponent((size) => " ".repeat(size), (text) => work(text.length))).toBeLessThan(GROWTH_EXPONENT_MAX);
  expect(growthExponent((size) => " ".repeat(size), (text) => work((text.length / 1_000) ** 2 * 4))).toBeGreaterThan(GROWTH_EXPONENT_MAX);
}, GROWTH_TEST_MS);

describe("a secret in what a person typed", () => {
  test("only a value stated for a secret word is taken from what a person typed, never a name in their code", () => {
    expect(secretsIn("the db login is admin1. oops, Hunter2pass")).toContain("admin1");
    expect(secretsIn("login admin / Hunter2pass")).toContain("Hunter2pass");
    for (const asked of ["ASK FIKI WHAT IS YOUR SECRET COLOR?", "ask fiki what is your secret color?", "what is your secret plan."]) expect([asked, secretsIn(asked)]).toEqual([asked, []]);
    expect(secretsIn("my secret is Zq9!aB7c?")).toContain("Zq9!aB7c");
    expect(secretsIn("kata sandi nya Hunter2pass")).toContain("Hunter2pass");
    expect(secretsIn("token: AbC123xyz789")).toContain("AbC123xyz789");
    for (const code of ["our service is UserService2 in src", "the token refresh lives in useFetchV2Hook", "the login form is AuthFormV2.tsx", "password hashing uses Argon2id", "the db is Hunter2pass. that's the password"]) expect(secretsIn(code), code).toEqual([]);
    expect(holdsSecret("the db is Hunter2pass", "the password is Hunter2pass")).toBe(true);
    expect(holdsSecret("the db is Hunter2pass")).toBe(false);
    expect(holdsSecret("the db is Hunter2pass. that's the password")).toBe(true);
  });
  test("a page name after the word login is not one", () => {
    for (const text of ["login/register", "bikin halaman login/daftar", "the login/signup page", "login / register", 'type === "password" ? "Show password" : "Hide password"']) expect(holdsSecret(text), text).toBe(false);
  });
  const repeated = (piece: string) => (size: number): string => piece.repeat(Math.ceil(size / piece.length));
  const shapes: ((size: number) => string)[] = [
    (size) => `${" ".repeat(size)}token=abcdef123`,
    ...["-eyJ", "login :", "login a / ", "password  ", "--token ", '"api_key": "', ":AA", "://:", "sk-", "kata sandi ", "x-api-key: ", `${"a".repeat(70)}=`, "Authorization: Bearer ", "DB_PASSWORD=x\n", "x://"].map(repeated),
  ];
  for (const shape of shapes) test(`its cost grows nearer the size than the square of it (${JSON.stringify(shape(20).slice(0, 20))})`, () => {
    for (const read of [secretsIn, (t: string) => coverKeys(t, [])]) expect(growthExponent(shape, read)).toBeLessThan(GROWTH_EXPONENT_MAX);
  }, GROWTH_TEST_MS);
});

describe("values known exactly", () => {
  test("only they are covered, the longest first", () => { expect(coverValues("ab abc d", ["abc", "ab"])).toBe("•••• •••• d"); });
  test("a value cut at any place of a live stream never comes through, and nothing else is lost", () => {
    const text = `start ${KEY} middle ${KEY}${KEY} end\n`, whole = coverValues(text, [KEY]);
    for (let at = 0; at <= text.length; at++) {
      const stream = new CoveredStream([KEY]);
      expect(stream.push(text.slice(0, at)) + stream.push(text.slice(at))).toBe(whole);
    }
    const slow = new CoveredStream([KEY]);
    expect([...text].map((c) => slow.push(c)).join("")).toBe(whole);
  });
});
