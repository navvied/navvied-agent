import { ChildEnv } from "../src/process-start.ts";
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { Jobs, defaultTools } from "../src/index.ts";
import { Redactor, Vault, hideSecrets, holdsSecret, redact, registerSecrets, secretsIn, secretsNow } from "../src/redact.ts";
import type { ToolContext } from "../src/types.ts";
import { HOOK_MS, cleanupAll, prompt, rig } from "./helpers.ts";
import { FAKE_GITLAB_TOKEN, FAKE_SLACK_WEBHOOK, FAKE_STRIPE_KEY } from "./fake-secrets.ts";

afterAll(cleanupAll, HOOK_MS);
const bash = defaultTools().find((t) => t.name === "Bash")!;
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
    // "MONKEY" has KEY in its name, so its value counts: a name that merely contains the word is hidden, which errs on the side of safety.
    expect(found).toContain("12345678901");
  });
  test("the keys of the configuration, as the engine registers them", () => {
    registerSecrets(["cfg-key-abcdefgh12345", undefined, "short"]);
    expect(redact("the key is cfg-key-abcdefgh12345 ok")).toBe("the key is [hidden] ok");
    expect(redact("short stays")).toBe("short stays");
  });
});

describe("what a key looks like, whatever it is called", () => {
  test("the common shapes become [hidden], and ordinary text is left alone", () => {
    const shapes = ["sk-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789aBcDeFgHiJkL", "sk-ant-api03-abcdefghijklmnopqrstuvwxyz", "ghp_abcdefghijklmnopqrstuvwxyz0123456789", "github_pat_11ABCDEFG0abcdefghijklmnop", "AKIAABCDEFGHIJKLMNOP", "AIzaSyA-abcdefghijklmnopqrstuvwxyz012345", "xoxb-1234567890-abcdefghij", "Bearer abcdefghijklmnopqrstuvwxyz0123456789"];
    for (const s of shapes) expect(redact(`value: ${s} end`, []), s).toBe("value: [hidden] end");
    for (const ordinary of ["risk-assessment-framework-2026-plan", "the task-runner is up", "disk-usage-report-for-the-month", "ask me anything", "sk-short", "list of AKIA things"]) expect(redact(ordinary, []), ordinary).toBe(ordinary);
  });
  test("a private key block is hidden whole, with its body", () => {
    const pem = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\nQgAAAAtzc2gtZWQyNTUx\n-----END OPENSSH PRIVATE KEY-----";
    expect(redact(`before\n${pem}\nafter`, [])).toBe("before\n[hidden]\nafter");
    expect(redact(`before\n-----BEGIN PRIVATE KEY-----\nMIIEvQ`, [])).toBe("before\n[hidden]");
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

describe("credentials of exact shapes, in the one check every part of the engine uses", () => {
  test("a token or a key of a known shape is hidden in text, in what a person typed and in the vault", () => {
    for (const k of KEYS) {
      expect(redact(`use ${k} now`, []), k).toBe("use [hidden] now");
      expect(secretsIn(`use ${k} now`), k).toContain(k);
      expect(new Vault().hide(`use ${k} now`, []).text, k).not.toContain(k);
    }
  });
  test("the password in an address is hidden, even with @ in it, and the rest of the address stays", () => {
    expect(redact("db at postgres://app:Hunter2pass@db.internal:5432/app ok", [])).toBe("db at postgres://app:[hidden]@db.internal:5432/app ok");
    expect(redact("db postgres://admin:p@ss@db/x ok", [])).toBe("db postgres://admin:[hidden]@db/x ok");
    expect(redact("see https://example.com/a:b@c and http://user@host/x", [])).toBe("see https://example.com/a:b@c and http://user@host/x");
  });
  test("ids, hashes, cursors, public keys, data and long names that a coding agent needs stay visible", () => {
    for (const open of PUBLIC) expect(redact(open, []), open.slice(0, 50)).toBe(open);
  });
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
  });
  test("more shapes: a PGP private key, chat webhooks", () => {
    expect(redact("a\n-----BEGIN PGP PRIVATE KEY BLOCK-----\nlQOYBF0\n-----END PGP PRIVATE KEY BLOCK-----\nb", [])).toBe("a\n[hidden]\nb");
    expect(redact(FAKE_SLACK_WEBHOOK, [])).toBe("https://hooks.slack.com/services/[hidden]");
    expect(redact("https://discord.com/api/webhooks/123456789012345678/abcdefGHIJKLmnopqrstuvwxyz0123456789", [])).toBe("https://discord.com/api/webhooks/[hidden]");
  });
  test("a line that names its value a password, a secret, a token or a key has the value hidden in any output, also in the middle of a line", () => {
    expect(redact("DB_PASSWORD=s3cretValue99\nNAME=app", [])).toBe("DB_PASSWORD=[hidden]\nNAME=app");
    expect(redact("data:\n  password: c3VwZXJzZWNyZXQ9\n  username: YWRtaW4=", [])).toBe("data:\n  password: [hidden]\n  username: YWRtaW4=");
    expect(redact('{"api_key": "abcd1234efgh5678"}', [])).toBe('{"api_key": "[hidden]"}');
    expect(redact("my token: abcdefgh12 is old", [])).toBe("my token: [hidden] is old");
  });
});

const MEGABYTE = 1_000_000;
const chunked = (text: string, size: number): string => { const r = new Redactor([]); let out = ""; for (let at = 0; at < text.length; at += size) out += r.push(text.slice(at, at + size)); return out + r.end(); };

const GROWTH_SIZES = [MEGABYTE / 8, MEGABYTE / 4, MEGABYTE / 2, MEGABYTE];
const LINEAR_EXPONENT = 1;
const QUADRATIC_EXPONENT = 2;
const GROWTH_EXPONENT_MAX = (LINEAR_EXPONENT + QUADRATIC_EXPONENT) / 2;
const GROWTH_TEST_MS = 120_000;
const cpuMs = (): number => { const used = process.cpuUsage(); return (used.user + used.system) / 1000; };
const GROWTH_RUNS = 3;
const MEASURED_LEAST_MS = 100;
const perCallMs = (read: () => unknown): number => { Bun.gc(true); const at = cpuMs(); let calls = 0; do { read(); calls++; } while (cpuMs() - at < MEASURED_LEAST_MS); return (cpuMs() - at) / calls; };
const bestMs = (read: () => unknown): number => Math.min(...Array.from({ length: GROWTH_RUNS }, () => perCallMs(read)));
const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
function growthExponent(make: (size: number) => string, read: (text: string) => unknown): number {
  const texts = GROWTH_SIZES.map(make);
  read(texts[0]!);
  const xs = GROWTH_SIZES.map(Math.log), ys = texts.map((t) => Math.log(bestMs(() => read(t)))), mx = mean(xs), my = mean(ys);
  return xs.reduce((sum, x, i) => sum + (x - mx) * (ys[i]! - my), 0) / xs.reduce((sum, x) => sum + (x - mx) ** 2, 0);
}
const LINE_SHAPES = ["DB_PASSWORD=s3cretValue99", "export API_TOKEN=abcd1234efgh", "  password: c3VwZXJzZWNyZXQ9", '{"api_key": "abcd 1234 efgh"}', "aws_secret_access_key = wJalrXUtnFEMI/K7MDENG"];
const VALUES = ["s3cretValue99", "abcd1234efgh", "c3VwZXJzZWNyZXQ9", "abcd 1234 efgh", "wJalrXUtnFEMI/K7MDENG"];
const B48 = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789aBcDeFgHiJkL";

describe("key lines, named values and key shapes, cut anywhere", () => {
  test("a key line cut at any position, even before its =, never lets its value through", () => {
    LINE_SHAPES.forEach((line, n) => {
      const text = `before\n${line}\nafter\n`, whole = redact(text, []);
      expect(whole, line).not.toContain(VALUES[n]!);
      for (let i = 0; i <= text.length; i++) {
        const r = new Redactor([]), out = r.push(text.slice(0, i)) + r.push(text.slice(i)) + r.end();
        expect(out, `${line} cut at ${i}`).toBe(whole);
      }
    });
  });
  test("a value under a secret name is hidden anywhere in a line, whatever it holds; boolean and number values and public names stay", () => {
    const hidden: [string, string][] = [
      ['const apiKey = "sk test value 123";', 'const apiKey = "[hidden]";'], ["stripeSecretKey = 'whsec_abc123def'", "stripeSecretKey = '[hidden]'"], ["tokenValue: abc123def456", "tokenValue: [hidden]"],
      ["curl --password=hunter22pw --verbose", "curl --password=[hidden] --verbose"], ["gh --token ghx123abc456 repo", "gh --token [hidden] repo"],
      ['curl -H "x-api-key: abcdef123456" https://x.example.com', 'curl -H "x-api-key: [hidden]" https://x.example.com'], ["Authorization: Bearer abcdefghijkl", "Authorization: Bearer [hidden]"],
      ["Authorization: token ghx123abc456", "Authorization: token [hidden]"], ["Authorization: Basic dXNlcjpwYXNz", "Authorization: Basic [hidden]"],
      ['resp {"user":"a","api_key":"abcdef123456"} ok', 'resp {"user":"a","api_key":"[hidden]"} ok'], ["DB_PASS=abcdef12", "DB_PASS=[hidden]"], ["MYSQL_PWD=abcdef12", "MYSQL_PWD=[hidden]"],
      ["pass: hunter22", "pass: [hidden]"], ["client_secret: abcdef123456", "client_secret: [hidden]"], ["cache redis://:s3cretpass@cache.internal:6379/0", "cache redis://:[hidden]@cache.internal:6379/0"],
    ];
    for (const [given, shown] of hidden) expect(redact(given, []), given).toBe(shown);
    for (const open of ["PASSWORD_HASH_ALGO=argon2id-v19", "auth_mode: interactive-login", "secret_name: prod-db-credentials", "SECRET_ARN=arn:aws:secretsmanager:us-east-1:123456789012:secret:prod", "csrf_token_name: X-CSRF-TOKEN", "session_token_expiry: 3600s-rolling", "pagination_token: CiAKGjBpNDd2", "password_policy: strong-and-long", "enable_auth: true", "api_key_count: 1234567", "token: 123"]) expect(redact(open, []), open).toBe(open);
    expect(redact("token: 123456789", [])).toBe("token: [hidden]");
  });
  test("sk- keys need their real body and a clean start; ssh key types, CSS names, words and paths stay", () => {
    for (const k of ["sk-ant-api03-abcdefghijklmnopqrstuvwxyz", "sk-proj-abcdefghijklmnopqrstuvwx", `sk-${B48}`]) expect(redact(`key ${k} end`, []), k).toBe("key [hidden] end");
    for (const open of ["sk-ecdsa-sha2-nistp256@openssh.com AAAAInNrLWVjZHNh me@host", "--sk-button-color: red;", "sk-button-primary", "see /sk-learn-introduction-to-machine-learning", `my-sk-${B48}`]) expect(redact(open, []), open).toBe(open);
    for (const k of [`x.sk-${B48}`, `/sk-${B48}`, "sk-None-abcdefghijklmnopqrstuvwxyz"]) expect(redact(k, [])).not.toContain(k.replace(/^[x./]+/, ""));
  });
  test("more key prefixes are known", () => {
    for (const k of [`gsk_${B48}`, `xai-${B48}${B48}`, `r8_${B48.slice(0, 37)}`, `GOCSPX-${B48.slice(0, 28)}`, `dop_v1_${"a1b2c3d4".repeat(8)}`, `sbp_${"a1b2c3d4".repeat(5)}`, `lin_api_${B48.slice(0, 40)}`, `glptt-${B48.slice(0, 24)}`, `123456789:AA${B48.slice(0, 33)}`]) expect(redact(`key ${k} end`, []), k).toBe("key [hidden] end");
  });
  const repeated = (piece: string) => (size: number): string => piece.repeat(Math.ceil(size / piece.length));
  const shapes: ((size: number) => string)[] = [
    (size) => `${" ".repeat(size)}token=abcdef123`,
    ...["-eyJ", "login :", "login a / ", "password  ", "--token ", '"api_key": "', ":AA", "://:", "sk-", "kata sandi ", "x-api-key: ", `${"a".repeat(70)}=`, "Authorization: Bearer ", "DB_PASSWORD=x\n", "x://"].map(repeated),
  ];
  for (const shape of shapes) {
    for (const [name, read] of [["redact", (t: string) => redact(t, [])], ["secretsIn", (t: string) => secretsIn(t)]] as const) {
      test(`each crafted input grows linearly: its cost grows nearer its size than the square of it (${name}, ${JSON.stringify(shape(20).slice(0, 20))})`, () => {
        const exponent = growthExponent(shape, read);
        expect(exponent, `grows as the size to the power ${exponent.toFixed(2)}`).toBeLessThan(GROWTH_EXPONENT_MAX);
      }, GROWTH_TEST_MS);
    }
  }
});

const LONG_LINES: [string, string][] = [
  [`${"x".repeat(1_500)} DB_PASSWORD=s3cretValue99 tail\n`, "s3cretValue99"],
  [`${"x".repeat(1_500)} {"password": "ab\\"cd\\"ef9"} tail\n`, 'ab\\"cd\\"ef9'],
  [`${"x".repeat(1_500)} gh --token ghx123abc456 repo\n`, "ghx123abc456"],
  [`${"x".repeat(1_500)} -H "x-api-key: abcdef123456" tail\n`, "abcdef123456"],
  [`${"x".repeat(1_500)}\n  password: my pass phrase 77\n`, "my pass phrase 77"],
];

describe("a named value is read by a small state machine, whatever the line length", () => {
  test("a value after a long line, cut at every position, gives the same output and never comes through", () => {
    for (const [text, value] of LONG_LINES) {
      const whole = redact(text, []);
      expect(whole, value).not.toContain(value);
      for (let i = 0; i <= text.length; i++) {
        const r = new Redactor([]), out = r.push(text.slice(0, i)) + r.push(text.slice(i)) + r.end();
        expect(out === whole, `${value} cut at ${i}`).toBe(true);
      }
    }
  });
  test("what a value under a secret name may show: references, calls, command substitutions, booleans, short numbers, prose; everything else is hidden whole", () => {
    const shown = ["password=$DB_PASS x", "password=${DB_PASS} x", "password = process.env.DB_PASSWORD", "token=os.environ['TOKEN']", "secret_key = settings.SECRET_KEY", "password=$(cat /run/secret) x", "token=`gen` x", "password=true", "password: 123", "Password: please type it below", "Token: not set yet", "gh --token --verbose repo", "password=", "auth: ok", "const apiKey = getApiKey(env);", 'token = os.getenv("API_KEY")', "password = vault.read('db')", "password=get_password() x", "password=<from-vault-9> x"];
    for (const open of shown) expect(redact(open, []), open).toBe(open);
    const hidden: [string, string][] = [
      ["password: 123456", "password: [hidden]"], ["password=ab$cdef12 x", "password=[hidden] x"], ["password=hunter2(2)22 x", "password=[hidden] x"], ["password=./secret.txt x", "password=[hidden] x"],
      ["password=~/pw/file x", "password=[hidden] x"], ['{"password":"hunt1"}', '{"password":"[hidden]"}'],
      ['password="ab\\"cd\\"ef" next', 'password="[hidden]" next'], ["password='it''s secret' next", "password='[hidden]' next"],
      ["token=sk-ant-api03-abcdefghijklmnopqrstuvwxyz/extra123 x", "token=[hidden] x"], ["  password: my pass phrase", "  password: [hidden]"],
    ];
    for (const [given, want] of hidden) expect(redact(given, []), given).toBe(want);
  });
  test("a value never gets a second mark, in the stream and in the vault", () => {
    expect(redact("token=abcdefgh12345678 here", ["abcdefgh12345678"])).toBe("token=[hidden] here");
    expect(new Vault().hide("token=abcdefgh12345678 here", ["abcdefgh12345678"])).toEqual({ text: "token=[hidden:1] here", count: 1 });
  });
  test("streaming in 4-byte pieces grows linearly, and finding thousands of known values grows linearly", () => {
    const inPieces = (text: string): void => { const r = new Redactor([]); for (let at = 0; at < text.length; at += 4) r.push(text.slice(at, at + 4)); r.end(); };
    const pieceGrowth = growthExponent((size) => "password=".repeat(Math.ceil(size / 9)), inPieces);
    expect(pieceGrowth, `4-byte pieces grow as the size to the power ${pieceGrowth.toFixed(2)}`).toBeLessThan(GROWTH_EXPONENT_MAX);
    const values = Array.from({ length: 5_000 }, (_, i) => `Kx${i.toString(36).padStart(6, "0")}Qz9`);
    const sample = (size: number): string => { let t = ""; for (let i = 0; t.length < size; i++) t += `word ${values[(i * 7) % values.length]} more text here `; return t.slice(0, size); };
    const growth = growthExponent(sample, (t) => hideSecrets(t, values));
    expect(growth, `hideSecrets grows as the size to the power ${growth.toFixed(2)}`).toBeLessThan(GROWTH_EXPONENT_MAX);
  }, GROWTH_TEST_MS);
});

describe("the check stays linear, lets output through live, and does not depend on how output is cut", () => {
  for (const piece of ["x://", "a:b@", "KEY", "token=", "sk-a", "eyJ.", "%4a", "Ab1/", "-----", "h1:", "ssh-rsa ", "password: x ", "SG.", "@", ":", "/", "data:;base64,", "Bearer ", "0123456789abcdef"]) {
    test(`every crafted shape costs about its size, never the square of it (${JSON.stringify(piece)})`, () => {
      const exponent = growthExponent((size) => piece.repeat(Math.ceil(size / piece.length)), (t) => redact(t, []));
      expect(exponent, `grows as the size to the power ${exponent.toFixed(2)}`).toBeLessThan(GROWTH_EXPONENT_MAX);
    }, GROWTH_TEST_MS);
  }
  test("an unbroken base64 stream is released as it comes, unchanged", () => {
    const stream = seeded(2 * MEGABYTE, BASE64), r = new Redactor([]);
    let live = "";
    for (let at = 0; at < stream.length; at += 65_536) { live += r.push(stream.slice(at, at + 65_536)); expect(at + 65_536 - live.length).toBeLessThanOrEqual(4_096 + 65_536); }
    expect(live + r.end()).toBe(stream);
  });
  test("the same output at 1 KB, 4 KB and 64 KB pieces as in one piece, secrets included", () => {
    const text = [...PUBLIC, ...KEYS.map((k) => `key ${k} here`), "DB_PASSWORD=s3cretValue99", "postgres://admin:p@ss@db/x", seeded(9_000, BASE64), JWT, "-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----"].join("\n").repeat(6);
    const whole = redact(text, []);
    for (const size of [1_024, 4_096, 65_536]) expect(chunked(text, size) === whole, `${size} bytes`).toBe(true);
  });
  test("a key split at a chunk end is held, and an address split after its scheme still hides its password", () => {
    const pieces = (...parts: string[]): string => { const r = new Redactor([]); return parts.map((p) => r.push(p)).join("") + r.end(); };
    expect(pieces("key sk-ant-abcd", "efghijklmnopqrstuvwx done")).toBe("key [hidden] done");
    expect(pieces("db postgres:", "//app:Hunter2pass@db.internal/x ok")).toBe("db postgres://app:[hidden]@db.internal/x ok");
    expect(pieces("db postgres:/", "/app:Hunter2pass@db.internal/x ok")).toBe("db postgres://app:[hidden]@db.internal/x ok");
  });
});

describe("a secret that arrives in pieces", () => {
  test("is found across the pieces, and ordinary text is not held back", () => {
    const r = new Redactor([KEY]);
    const out = [r.push("ready on port 3000\nthe key "), r.push(KEY.slice(0, 9)), r.push(KEY.slice(9)), r.push(" and more\n"), r.end()].join("");
    expect(out).toBe("ready on port 3000\nthe key [hidden] and more\n");
    const quick = new Redactor([KEY]);
    expect(quick.push("listening on http://localhost:3000\n")).toBe("listening on http://localhost:3000\n");
  });
  test("a shape begun in one piece and finished in the next is hidden; a private key over several pieces leaks none of its body", () => {
    const r = new Redactor([]);
    expect(r.push("token sk-AbCdEfGhIjKlMnOp") + r.push("QrStUvWxYz0123456789aBcDeFgHiJkL done") + r.end()).toBe("token [hidden] done");
    const k = new Redactor([]);
    const parts = ["pre ", "-----BEGIN RSA PRIV", "ATE KEY-----\nMIIEowIBAAKCAQEA", "7x9sECRETBODY\n-----END RSA PRIVATE KEY-----\n", "post"];
    const out = parts.map((p) => k.push(p)).join("") + k.end();
    expect(out).toBe("pre [hidden]\npost");
    expect(out).not.toContain("SECRETBODY");
  });
  test("what is held is given at the end: a text that only ends like the start of a key is still shown", () => {
    const r = new Redactor([KEY]);
    expect(r.push("it ends with sk-")).toBe("it ends with ");
    expect(r.end()).toBe("sk-");
  });
});

/** The stream as a person's window would see it: everything the redactor let through, whole. */
const streamed = (secrets: string[], pieces: string[]): string => { const r = new Redactor(secrets); return pieces.map((p) => r.push(p)).join("") + r.end(); };
const LONG = "4-another-secret-value-that-starts-with-the-last-letter-of-KEY";
const PEM = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----";
const SAMPLE = `before\nenv: ${KEY}\nshape: sk-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789aBcDeFgHiJkL and ghp_abcdefghijklmnopqrstuvwxyz0123456789\n${PEM}\nBearer abcdefghijklmnopqrstuvwxyz0123\nafter ${KEY}`;
const LEAKS = [KEY, "sk-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789aBcDeFgHiJkL", "ghp_abcdefghijklmnopqrstuvwxyz0123456789", "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC", "abcdefghijklmnopqrstuvwxyz0123"];

describe("a secret split between two pieces, wherever the cut falls", () => {
  const colliding = [[KEY], [KEY, LONG], [LONG, KEY], [KEY, "9Zq-something-else", "k-x-secret-starting-like-the-end", "sk-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789aBcDeFgHiJkL-longer-than-the-shape"]];
  test.each(colliding)("every single cut of the text hides every secret (secrets: %p)", (...secrets) => {
    for (let i = 0; i <= SAMPLE.length; i++) {
      const out = streamed(secrets, [SAMPLE.slice(0, i), SAMPLE.slice(i)]);
      for (const leak of LEAKS) expect(out).not.toContain(leak);
      expect(out).toContain("before");
      expect(out).toContain("after [hidden]");
    }
  });
  test("every pair of cuts, and a piece of one character at a time", () => {
    const secrets = [KEY, LONG];
    for (let i = 0; i < SAMPLE.length; i += 3) for (let j = i; j <= SAMPLE.length; j += 7) {
      const out = streamed(secrets, [SAMPLE.slice(0, i), SAMPLE.slice(i, j), SAMPLE.slice(j)]);
      for (const leak of LEAKS) expect(out).not.toContain(leak);
    }
    const out = streamed(secrets, [...SAMPLE]);
    for (const leak of LEAKS) expect(out).not.toContain(leak);
    expect(out).toBe(streamed(secrets, [SAMPLE]));
  });
  test("a text that ends with the whole key, and another secret that starts like its last letter, is hidden at the end of the stream and in one piece", () => {
    expect(redact(`mine\n${KEY}`, [KEY, LONG])).toBe("mine\n[hidden]");
    expect(streamed([KEY, LONG], [`mine\n${KEY}`])).toBe("mine\n[hidden]");
    // And when the rest of the longer secret does arrive, it is hidden as one.
    expect(streamed([`${KEY}-and-more-after-it`, KEY], [`x ${KEY}`, "-and-more-after-it y"])).toBe("x [hidden] y");
  });
  test("the text between is not lost: the same characters come out, only the secrets changed", () => {
    for (let i = 0; i <= SAMPLE.length; i++) expect(streamed([KEY, LONG], [SAMPLE.slice(0, i), SAMPLE.slice(i)])).toBe(streamed([KEY, LONG], [SAMPLE]));
  });
});

describe("through Bash", () => {
  const ctx = (): ToolContext => { const allowed = ChildEnv.forNavvied(); return { cwd: process.cwd(), signal: new AbortController().signal, emit: () => undefined, allowPrivateNetwork: false, env: allowed, jobs: new Jobs(() => undefined, Date.now, { env: () => allowed }) }; };
  test("env, echo and a file that holds a key never give it away; a key of a shape nobody registered is hidden too", async () => {
    process.env.NAVVIED_FAKE_API_KEY = KEY;
    // Another secret that starts like the key ends: it must not make the key look unfinished at the end of the output.
    process.env.NAVVIED_OTHER_TOKEN = LONG;
    try {
      const out = await bash.run({ command: `env; echo "$NAVVIED_FAKE_API_KEY"; echo "mine: sk-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789aBcDeFgHiJkL"; printf '%s' "$NAVVIED_FAKE_API_KEY" | rev | rev` }, ctx());
      expect(out).not.toContain(KEY);
      expect(out).not.toContain("sk-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789aBcDeFgHiJkL");
      expect(out).toContain("NAVVIED_FAKE_API_KEY=[hidden]");
      expect(out).toContain("mine: [hidden]");
    } finally { delete process.env.NAVVIED_FAKE_API_KEY; delete process.env.NAVVIED_OTHER_TOKEN; }
  });
  test("what is saved to a file because it was long is hidden too", async () => {
    process.env.NAVVIED_FAKE_TOKEN = KEY;
    process.env.NAVVIED_OTHER_TOKEN = LONG;
    try {
      const out = await bash.run({ command: `echo "$NAVVIED_FAKE_TOKEN"; head -c 60000 /dev/zero | tr '\\0' 'x'; printf '%s' "$NAVVIED_FAKE_TOKEN"`, }, { ...ctx(), window: 8_000 });
      const saved = /saved in (\S+):/.exec(out)?.[1];
      expect(saved).toBeDefined();
      expect(readFileSync(saved!, "utf8")).not.toContain(KEY);
      expect(readFileSync(saved!, "utf8")).toContain("[hidden]");
      expect(out).not.toContain(KEY);
      rmSync(dirname(saved!), { recursive: true, force: true });
    } finally { delete process.env.NAVVIED_FAKE_TOKEN; delete process.env.NAVVIED_OTHER_TOKEN; }
  });
  test("a command in the background whose last write is the key, with another secret that starts like its end: BashOutput never has it", async () => {
    process.env.NAVVIED_FAKE_SECRET = KEY;
    process.env.NAVVIED_OTHER_TOKEN = LONG;
    try {
      const c = ctx();
      await bash.run({ command: `printf '%s' "\${NAVVIED_FAKE_SECRET:0:11}"; sleep 0.4; printf '%s' "\${NAVVIED_FAKE_SECRET:11}"`, run_in_background: true }, c);
      const output = defaultTools().find((t) => t.name === "BashOutput")!;
      await output.run({ job_id: "job1", wait: 10 }, c);
      await Bun.sleep(600);
      const seen = (await output.run({ job_id: "job1" }, c)) + JSON.stringify(c.jobs.list());
      expect(seen).not.toContain(KEY.slice(11));
      expect(seen).not.toContain(KEY.slice(0, 11));
      c.jobs.close();
    } finally { delete process.env.NAVVIED_FAKE_SECRET; delete process.env.NAVVIED_OTHER_TOKEN; }
  });
  test("a command in the background that prints a key in two writes: BashOutput never has it", async () => {
    process.env.NAVVIED_FAKE_SECRET = KEY;
    try {
      const c = ctx();
      await bash.run({ command: `printf '%s' "\${NAVVIED_FAKE_SECRET:0:8}"; sleep 0.4; printf '%s\\n' "\${NAVVIED_FAKE_SECRET:8}"; echo done-printing`, run_in_background: true }, c);
      const output = defaultTools().find((t) => t.name === "BashOutput")!;
      const seen = (await output.run({ job_id: "job1", wait: 10, until: "done-printing" }, c)) + (await output.run({ job_id: "job1" }, c));
      expect(seen).not.toContain(KEY);
      expect(seen).not.toContain(KEY.slice(0, 8));
      expect(seen).toContain("[hidden]");
      c.jobs.close();
    } finally { delete process.env.NAVVIED_FAKE_SECRET; }
  });
});

describe("through the engine: events", () => {
  test("nothing the engine says (the live output, the step's output, the job's last line) holds the key", async () => {
    process.env.NAVVIED_FAKE_PASSWORD = KEY;
    process.env.NAVVIED_OTHER_TOKEN = LONG;
    try {
      const r = rig((req) => (req.messages.at(-1)?.role === "tool" ? { text: "done" } : { calls: [{ name: "Bash", args: { command: `echo start; sleep 0.3; echo "$NAVVIED_FAKE_PASSWORD"; sleep 0.3; echo end` } }, { name: "Bash", args: { command: `echo "$NAVVIED_FAKE_PASSWORD"`, run_in_background: true } }] }), { env: { keep: ["NAVVIED_FAKE_PASSWORD"] } });
      await r.turn(prompt("go", { mode: "auto" }));
      await Bun.sleep(300);
      const all = JSON.stringify(r.events) + JSON.stringify(r.provider.requests);
      expect(all).not.toContain(KEY);
      expect(all).toContain("[hidden]");
      expect(r.of("tool").some((e) => e.live !== undefined)).toBe(true);
      r.cleanup();
    } finally { delete process.env.NAVVIED_FAKE_PASSWORD; delete process.env.NAVVIED_OTHER_TOKEN; }
  }, 30_000);
});
