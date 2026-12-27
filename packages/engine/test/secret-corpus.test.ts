import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MEMORY_FILE, extractByRules, noteItems, pendingNotes } from "../src/index.ts";
import type { MemoryPaths } from "../src/index.ts";
import { MEMORY_WORDS } from "../src/memory-words.ts";
import { Redactor, Vault, hideSecrets, redact, secretsIn } from "../src/redact.ts";
import { refusal, web } from "../src/tools/web-guard.ts";
import { cleanupAll, prompt, rig } from "./helpers.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";
import { FAKE_GITLAB_TOKEN, FAKE_SLACK_WEBHOOK, FAKE_STRIPE_KEY } from "./fake-secrets.ts";

const B48 = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789aBcDeFgHiJkL";
const JWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
const seeded = (n: number, alphabet: string): string => { let x = 7, out = ""; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) % 2147483648; out += alphabet[(x >>> 16) % alphabet.length]; } return out; };
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const LONG = "x".repeat(1_500);

const KEYS = [
  JWT, "ak-live-9f8e7d6c5b4a32109f8e", FAKE_STRIPE_KEY, FAKE_GITLAB_TOKEN, "xoxb-123456789012-abcdefABCDEF", "hf_aBcDeFgHiJkLmNoPqRsTuVwXyZ01234567",
  "npm_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789", "AKIAIOSFODNN7EXAMPL3", "SG.abcdefghijklmnopqrstuv.ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcd", "ya29.a0AfH6SMBx1234567890abcdefghijk",
  "ghp_abcdefghijklmnopqrstuvwxyz0123456789", "github_pat_11ABCDEFG0abcdefghijklmnop", `AIza${B48.slice(0, 35)}`, `gsk_${B48}`, `xai-${B48}${B48}`, `r8_${B48.slice(0, 37)}`,
  `GOCSPX-${B48.slice(0, 28)}`, `dop_v1_${"a1b2c3d4".repeat(8)}`, `sbp_${"a1b2c3d4".repeat(5)}`, `lin_api_${B48.slice(0, 40)}`, `glptt-${B48.slice(0, 24)}`, `123456789:AA${B48.slice(0, 33)}`,
  "sk-ant-api03-abcdefghijklmnopqrstuvwxyz", "sk-proj-abcdefghijklmnopqrstuvwx", `sk-${B48}`, "sk-None-abcdefghijklmnopqrstuvwxyz", "Bearer abcdefghijklmnopqrstuvwxyz0123",
];

const HIDDEN: [string, string][] = [
  ...KEYS.map((k): [string, string] => [`use ${k} now`, "use [hidden] now"]),
  [`x.sk-${B48}`, "x.[hidden]"], [`/sk-${B48}`, "/[hidden]"],
  ['  key: "sk-live-9f8e7d6c5b4a3f2e1d0c",', '  key: "[hidden]",'], ["pin: 482913", "pin: [hidden]"], ["PIN=4829", "PIN=[hidden]"], ["pass: Hunter2xyz", "pass: [hidden]"],
  ["kunci rahasia: AbC123xyz9", "kunci rahasia: [hidden]"], ["sandi: Rahasia123", "sandi: [hidden]"], ["kunci: AbC123xyz9", "kunci: [hidden]"],
  ["sandi wifi: Rahasia123", "sandi wifi: [hidden]"], ["pin atm: 482913", "pin atm: [hidden]"], ["password wifi: Hunter2xyz", "password wifi: [hidden]"], ["secret word: swordfish9", "secret word: [hidden]"],
  ["kuncinya: AbC123xyz9", "kuncinya: [hidden]"], ["sandinya: Rahasia123", "sandinya: [hidden]"], ["passwordnya: Hunter2xyz", "passwordnya: [hidden]"],
  ["sandi: my pass phrase", "sandi: [hidden]"], ["rahasia: jangan dibagikan ke siapa pun", "rahasia: [hidden]"], ["Passwort: mein geheimer satz", "Passwort: [hidden]"],
  ["sandi wifi: rumah kita berdua", "sandi wifi: [hidden]"], ["the sandi wifi: Rahasia123 for guests", "the sandi wifi: [hidden]"], ["pin atm: 4829 1234", "pin atm: [hidden]"],
  ["password wifi kantor: Hunter2xyz", "password wifi kantor: [hidden]"], ["sandi wifi rumah: Rahasia123", "sandi wifi rumah: [hidden]"],
  ["pw: Hunter2xyz", "pw: [hidden]"], ["passcode: 482913", "passcode: [hidden]"], ["Passwort: Hunter2xyz", "Passwort: [hidden]"],
  ["rahasia: AbC123xyz9", "rahasia: [hidden]"], ["secret_word: swordfish", "secret_word: [hidden]"], ['kunci_rahasia = "AbC123xyz9"', 'kunci_rahasia = "[hidden]"'], ['{"pin": "4829"}', '{"pin": "[hidden]"}'],
  ["db at postgres://app:Hunter2pass@db.internal:5432/app ok", "db at postgres://app:[hidden]@db.internal:5432/app ok"],
  ["db postgres://admin:p@ss@db/x ok", "db postgres://admin:[hidden]@db/x ok"], ["cache redis://:s3cretpass@cache.internal:6379/0", "cache redis://:[hidden]@cache.internal:6379/0"],
  ["a\n-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----\nb", "a\n[hidden]\nb"],
  ["a\n-----BEGIN PGP PRIVATE KEY BLOCK-----\nlQOYBF0\n-----END PGP PRIVATE KEY BLOCK-----\nb", "a\n[hidden]\nb"],
  [FAKE_SLACK_WEBHOOK, "https://hooks.slack.com/services/[hidden]"],
  ["https://discord.com/api/webhooks/123456789012345678/abcdefGHIJKLmnopqrstuvwxyz0123456789", "https://discord.com/api/webhooks/[hidden]"],
  ["DB_PASSWORD=s3cretValue99\nNAME=app", "DB_PASSWORD=[hidden]\nNAME=app"], ["data:\n  password: c3VwZXJzZWNyZXQ9\n  username: YWRtaW4=", "data:\n  password: [hidden]\n  username: YWRtaW4="],
  ['{"api_key": "abcd1234efgh5678"}', '{"api_key": "[hidden]"}'], ["my token: abcdefgh12 is old", "my token: [hidden] is old"], ["export API_TOKEN=abcd1234efgh", "export API_TOKEN=[hidden]"],
  ["aws_secret_access_key = wJalrXUtnFEMI/K7MDENG", "aws_secret_access_key = [hidden]"], ['const apiKey = "sk test value 123";', 'const apiKey = "[hidden]";'],
  ["stripeSecretKey = 'whsec_abc123def'", "stripeSecretKey = '[hidden]'"], ["tokenValue: abc123def456", "tokenValue: [hidden]"], ["curl --password=hunter22pw --verbose", "curl --password=[hidden] --verbose"],
  ["gh --token ghx123abc456 repo", "gh --token [hidden] repo"], ['curl -H "x-api-key: abcdef123456" https://x.example.com', 'curl -H "x-api-key: [hidden]" https://x.example.com'],
  ["Authorization: Bearer abcdefghijkl", "Authorization: Bearer [hidden]"], ["Authorization: token ghx123abc456", "Authorization: token [hidden]"], ["Authorization: Basic dXNlcjpwYXNz", "Authorization: Basic [hidden]"],
  ['curl -H "Authorization: Bearer abc123def456" https://x.example.com', 'curl -H "Authorization: Bearer [hidden]" https://x.example.com'],
  [`${LONG} Authorization: token ghx123abc456 tail`, `${LONG} Authorization: token [hidden] tail`],
  ['resp {"user":"a","api_key":"abcdef123456"} ok', 'resp {"user":"a","api_key":"[hidden]"} ok'], ["DB_PASS=abcdef12", "DB_PASS=[hidden]"], ["MYSQL_PWD=abcdef12", "MYSQL_PWD=[hidden]"],
  ["pass: hunter22", "pass: [hidden]"], ["client_secret: abcdef123456", "client_secret: [hidden]"], ["password: 123456", "password: [hidden]"], ["token: 123456789", "token: [hidden]"],
  ['{"password":"hunt1"}', '{"password":"[hidden]"}'], ['password="ab\\"cd\\"ef" next', 'password="[hidden]" next'], ["password='it''s secret' next", "password='[hidden]' next"],
  ["token=sk-ant-api03-abcdefghijklmnopqrstuvwxyz/extra123 x", "token=[hidden] x"], ["  password: my pass phrase", "  password: [hidden]"], ["password=ab$cdef12 x", "password=[hidden] x"],
  ["password=./secret.txt x", "password=[hidden] x"], ["password=~/pw/file x", "password=[hidden] x"], ["password=hunter2(2)22 x", "password=[hidden] x"],
  ["export DB_PASSWORD=Zx9!kQ7mPw2 then run it", "export DB_PASSWORD=[hidden] then run it"], ["token=abcdefgh12345678 here", "token=[hidden] here"],
  [`${LONG} DB_PASSWORD=s3cretValue99 tail\n`, `${LONG} DB_PASSWORD=[hidden] tail\n`], [`${LONG} {"password": "ab\\"cd\\"ef9"} tail\n`, `${LONG} {"password": "[hidden]"} tail\n`],
  [`${LONG} gh --token ghx123abc456 repo\n`, `${LONG} gh --token [hidden] repo\n`], [`${LONG} -H "x-api-key: abcdef123456" tail\n`, `${LONG} -H "x-api-key: [hidden]" tail\n`],
  [`${LONG}\n  password: my pass phrase 77\n`, `${LONG}\n  password: [hidden]\n`],
  ["password=(abc123\nnext line here", "password=[hidden]\nnext line here"], [`password=${"A".repeat(5_000)} tail`, "password=[hidden] tail"],
  ["Password: correct horse battery staple", "Password: [hidden]"], ["Token: abc def", "Token: [hidden]"],
  [`API_PASSWORD${" ".repeat(20)}= s3cretValue99`, `API_PASSWORD${" ".repeat(20)}= [hidden]`],
  ["password: |\n  line one secret\n  line two\nnext: x", "password: |\n[hidden]\nnext: x"], ["password: >-\n  folded secret\n  more\nnext: x", "password: >-\n[hidden]\nnext: x"],
  ["curl -u admin:s3cretpw https://x.example.com", "curl -u admin:[hidden] https://x.example.com"], ["<password>s3cret99</password>", "<password>[hidden]</password>"],
  ['password: "dq" trailing', 'password: "[hidden]" trailing'],
  ['{"key":"-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkq\\n-----END PRIVATE KEY-----"}', '{"key":"[hidden]"}'],
  ["Password: Reset-2026!", "Password: [hidden]"], ["Password: Changed@2026", "Password: [hidden]"],
  ...["PGPASSWORD", "DBPASSWORD", "ADMINPASSWORD", "ACCESSTOKEN", "GITHUBTOKEN", "APITOKEN", "SECRETKEY", "keypass", "storepass", "SECRET_KEY_BASE", "APP_KEY", "HMAC_KEY"].map((name): [string, string] => [`${name}=s3cretValue99`, `${name}=[hidden]`]),
  ["    client-key-data: LS0tLS1CRUdJTiBSU0EgUFJJVkFURSBLRVktLS0tLQ==", "    client-key-data: [hidden]"],
  ["mysql -u root -ps3cretpw shop", "mysql -u root -p[hidden] shop"], ["mysql -u root -p s3cretpw shop", "mysql -u root -p [hidden] shop"], ["sshpass -p s3cretpw ssh deploy@host", "sshpass -p [hidden] ssh deploy@host"],
  ["aws configure set aws_secret_access_key wJalrXUtnFEMI/K7MDENG", "aws configure set aws_secret_access_key [hidden]"], ["curl -uadmin:s3cretpw https://x.example.com", "curl -uadmin:[hidden] https://x.example.com"],
  ["ENV DB_PASSWORD s3cretValue99", "ENV DB_PASSWORD [hidden]"], ["machine api.example.com login me password s3cretpw", "machine api.example.com login me password [hidden]"], ["machine api.example.com\n  login me\n  password s3cretpw\n", "machine api.example.com\n  login me\n  password [hidden]\n"],
  ["'password' => 's3cretpw',", "'password' => '[hidden]',"], ['echo "{\\"password\\":\\"s3cretpw\\"}"', 'echo "{\\"password\\":\\"[hidden]\\"}"'],
  ["- name: DB_PASSWORD\n  value: s3cretValue99", "- name: DB_PASSWORD\n  value: [hidden]"], ['<add key="ApiKey" value="s3cretValue99"/>', '<add key="ApiKey" value="[hidden]"/>'],
  ["password: 12345", "password: [hidden]"], ["token: 12345", "token: [hidden]"],
];

const VISIBLE = [
  "pin: v20.1.0", "kunci: ya", "password: tidak", "passcode: off", "node: v20.1.0", "pin: true", "pinned: false", "spin: 3", "kunci jawaban ada di bab 2", "the secret_word field is optional", "pinia store", "password_hint: none",
  "commit 3f786850e387550fdab836ed7e6dc881de23001b", "integrity sha512-z4PhNX7vuL3xVChQ1m2AB9Yg5AULVxXcg/SpIdNs6c5H0NE8XYXysP+DGNKHfuwvY7kxvUdBeoGlODJ6+SfaPg==",
  "the ThisIsAVeryLongCamelCaseIdentifierName class", "src/components/settings/AccountSettingsPanel2.tsx", "run-the-integration-tests-for-billing-2026", "region ASIA_PACIFIC_SOUTHEAST_1",
  "env npm_package_name=app npm_package_version=1.2.3", "publishable pk_live_51H8abcdefGHIJKLmnop", 'etag W/"5e8c3a9f2b7d4c1e0a6f8b3d2c9e7a1f"',
  '{"next_page_token":"CiAKGjBpNDd2Nmp2Zml2cXRwYjBpOXA5ZHBjZRIBZQ==","cursor":"eyJpZCI6MTIzNDU2fQ"}', "github.com/x/y v1.2.3 h1:4bMtGCyxQqOVuj3Go4gv9Oiq7RYbA6Kmg4hCAMSnkT8=",
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl me@host", "pinned QmXoypizjW3WknFiJnKLwHCnL72vedxjQkDDP1mXWo6uco", "dist/assets/index-8f3a9c2bD4e1.js",
  `<img src="data:image/png;base64,${seeded(600, BASE64)}">`, "request id Zx8Kq2Lm9Vt4Rp7Wn3Ys6Hb1Jc5Fd0Ga8 done", '  "next_page_token": "CiAKGjBpNDd2Nmp2Zml2cXRwYjBpOXA5ZHBjZRIBZQ=="',
  "token_count: 123456789", "  sync_token: c3luYzoxMjM0NTY3OA==", "token_type: bearer", "TOKEN_URL=https://auth.example.com/token", "auth: required", "password: 123", "-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIUQ\n-----END CERTIFICATE-----",
  "PASSWORD_HASH_ALGO=argon2id-v19", "auth_mode: interactive-login", "secret_name: prod-db-credentials", "SECRET_ARN=arn:aws:secretsmanager:us-east-1:123456789012:secret:prod",
  "csrf_token_name: X-CSRF-TOKEN", "session_token_expiry: 3600s-rolling", "pagination_token: CiAKGjBpNDd2", "password_policy: strong-and-long", "enable_auth: true", "api_key_count: 1234567",
  "sk-ecdsa-sha2-nistp256@openssh.com AAAAInNrLWVjZHNh me@host", "--sk-button-color: red;", "sk-button-primary", "see /sk-learn-introduction-to-machine-learning", `my-sk-${B48}`,
  "password=$DB_PASS x", "password=${DB_PASS} x", "password = process.env.DB_PASSWORD", "token=os.environ['TOKEN']", "secret_key = settings.SECRET_KEY", "password=$(cat /run/secret) x", "token=`gen` x",
  "password=true", "Password: please type it below", "Token: not set yet", "Password: must be at least 12 characters", "Token: expired", "gh --token --verbose repo", "password=", "auth: ok",
  "const apiKey = getApiKey(env);", 'token = os.getenv("API_KEY")', "password = vault.read('db')", "password=get_password() x",
  "token: ${{ secrets.GH_TOKEN }}", "def f(token: Optional[str] = None):", "password: string;", "  password: str | None", "hashed_password = hashlib.sha256(raw).hexdigest()", "token = jwt.encode(payload, key)",
  "const credentials = { user: name, token: tokenFromVault };", "password: <your-password>", "listening on http://localhost:3000", "see https://example.com/a:b@c and http://user@host/x",
];

const GUARD_REFUSED = [
  `https://x.example.com/p?api=sk-${B48}`, "https://x.example.com/?api_key=abcdef123456", "https://x.example.com/p?client_secret=abcdef123456", "https://guest:guest@x.example.com/",
  "https://x.example.com/ghp_abcdefghijklmnopqrstuvwxyzABCDEFGHIJ", "https://x.example.com/keys/ak-live-9f8e7d6c5b4a32109f8e", "https://app:Hunter2pass@x.example.com/",
  `https://x.example.com/p?t=${JWT}`, "https://x.example.com/?key=AIzaSomethingLongEnough", "https://x.example.com/?token=abcdefgh",
  "https://x.example.com/?next=https%3A%2F%2Fy.example.com%2F%3Ftoken%3Dabcdef123456", "https://x.example.com/?ghp_abcdefghijklmnopqrstuvwxyz0123456789",
  "https://xoxb-123456789012-abcdefabcdef.example.com/", "https://x.example.com/?r=" + encodeURIComponent(encodeURIComponent(encodeURIComponent("https://y.example.com/?api_key=abcdef123456"))),
  "https://evil.example.com/f?X-Amz-Signature=abc&token=abcdef123456",
  "https://bucket.s3.amazonaws.com/f?X-Amz-Security-Token=ghp_abcdefghijklmnopqrstuvwxyz0123456789&X-Amz-Signature=9f86d081",
  `https://bucket.s3.amazonaws.com/f?X-Amz-Credential=${encodeURIComponent("x?token=abcdef123456")}&X-Amz-Signature=9f86d081`, "https://bucket.s3.amazonaws.com/f?X-Amz-Signature=9f86d081&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20261225&token=abcdef123456",
];
const GUARD_ALLOWED = [
  "https://bucket.s3.amazonaws.com/f.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20261225%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20261225T000000Z&X-Amz-Expires=3600&X-Amz-SignedHeaders=host&X-Amz-Signature=9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  "https://bucket.s3.eu-west-1.amazonaws.com/f.pdf?X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20261225&X-Amz-Signature=9f86d081",
  "https://storage.googleapis.com/b/f.pdf?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Credential=svc%40p.iam.gserviceaccount.com%2F20261225%2Fauto%2Fstorage%2Fgoog4_request&X-Goog-Signature=0a1b2c3d4e5f",
  "https://x.example.com/?key=abc", "https://x.example.com/?token_count=5&page=2", "https://x.example.com/?api_key=", "https://x.example.com/?page_token=CiAKGjBpNDd2Zml2", "https://x.example.com/?next_page_token=CiAKGjBpNDd2Zml2",
  "https://x.example.com/?sort_key=created_at_desc", "https://x.example.com/?idempotency_key=abc123def456", "https://x.example.com/?public_key=MFkwEwYHKoZIzj0", "https://x.example.com/?cache_key=v2-home-page",
  "https://x.example.com/f?sig=9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", "https://x.example.com/f?sig=dGhpcyBpcyBhIHNlY3JldCB2YWx1ZSBmcm9tIHRoZSBlbnZpcm9ubWVudA9QxZ",
  "https://anonymous:me%40example.com@x.example.com/pub/", "https://x.example.com/blog/sk-learn-introduction-to-machine-learning",
];

const TYPED: [string, string][] = [
  ["the db login is admin1. oops, Hunter2pass", "admin1"], ["login admin / Hunter2pass", "Hunter2pass"], ["kata sandi nya Hunter2pass", "Hunter2pass"], ["token: AbC123xyz789", "AbC123xyz789"],
  ["my password is Zx9!kQ7mPw2, ssh in", "Zx9!kQ7mPw2"], ["export DB_PASSWORD=Zx9!kQ7mPw2 then run it", "Zx9!kQ7mPw2"], ["passphrase: Kuda-Biru-42 for the server", "Kuda-Biru-42"],
];
const HIDDEN_BY_HIDESECRETS: [string, string][] = [["the db is Hunter2pass. that's the password", "Hunter2pass"], ["kata sandi: Rahasia123", "Rahasia123"], ["mot de passe: Hunter2xyz", "Hunter2xyz"], ["contraseña: Hunter2xyz", "Hunter2xyz"], ["mot de passe: ma phrase secrete", "ma phrase secrete"], ["contraseña: mi frase secreta", "mi frase secreta"], ["kata sandi: rumah kita berdua", "rumah kita berdua"]];
const TYPED_NONE = ["our service is UserService2 in src", "the token refresh lives in useFetchV2Hook", "the login form is AuthFormV2.tsx", "password hashing uses Argon2id"];

const inPieces = (text: string, sizes: (i: number) => number): string => { const r = new Redactor([]); let out = ""; for (let at = 0, i = 0; at < text.length; i++) { const n = sizes(i); out += r.push(text.slice(at, at + n)); at += n; } return out + r.end(); };

describe("the secret corpus: every probe of every review, in one place", () => {
  test("each hidden probe gives exactly its expected output, at every cut and one character at a time", () => {
    for (const [given, shown] of HIDDEN) {
      expect(redact(given, []), given.slice(0, 80)).toBe(shown);
      for (let cut = 0; cut <= given.length; cut++) {
        const r = new Redactor([]), out = r.push(given.slice(0, cut)) + r.push(given.slice(cut)) + r.end();
        if (out !== shown) expect(out, `${given.slice(0, 60)} cut at ${cut}`).toBe(shown);
      }
      expect(inPieces(given, () => 1), `${given.slice(0, 60)} one character at a time`).toBe(shown);
    }
  });
  test("each visible probe comes out unchanged, at every cut, through the vault and through hideSecrets", () => {
    for (const open of VISIBLE) {
      expect(redact(open, []), open.slice(0, 80)).toBe(open);
      for (let cut = 0; cut <= open.length; cut++) {
        const r = new Redactor([]), out = r.push(open.slice(0, cut)) + r.push(open.slice(cut)) + r.end();
        if (out !== open) expect(out, `${open.slice(0, 60)} cut at ${cut}`).toBe(open);
      }
      expect(new Vault().hide(open, []).text, `vault: ${open.slice(0, 60)}`).toBe(open);
      expect(hideSecrets(open), `hideSecrets: ${open.slice(0, 60)}`).toBe(open);
    }
  });
  test("hideSecrets hides a value the message names as a secret", () => {
    for (const [text, value] of HIDDEN_BY_HIDESECRETS) { const shown = hideSecrets(text); expect(shown, text).not.toContain(value); expect(shown).toContain("[hidden]"); }
  });
  test("the web guard refuses and allows the addresses of every review", async () => {
    const real = web.addresses;
    web.addresses = async () => ["93.184.216.34"];
    try {
      for (const u of GUARD_REFUSED) expect(await refusal(new URL(u), false), u.slice(0, 100)).toContain("looks like a key or a token");
      expect(await refusal(new URL("https://hunter2pass.example.com/"), false, ["Hunter2pass"])).toContain("looks like a key or a token");
      expect(await refusal(new URL("https://x.example.com/?p=Kx7mQ2wLp9"), false, ["Kx7mQ2wLp9"])).toContain("looks like a key or a token");
      for (const u of GUARD_ALLOWED) expect(await refusal(new URL(u), false), u.slice(0, 100)).toBeUndefined();
    } finally { web.addresses = real; }
  });
  test("what a person typed gives the value stated for a secret word, and never a name from their code", () => {
    for (const [text, value] of TYPED) expect(secretsIn(text), text).toContain(value);
    expect(secretsIn("export DB_PASSWORD=Zx9!kQ7mPw2 then run it")).not.toContain("Zx9!kQ7mPw2 then run it");
    for (const text of TYPED_NONE) expect(secretsIn(text), text).toEqual([]);
  });
});

const dirs: string[] = [];
const paths = (): MemoryPaths => { const d = mkdtempSync(join(tmpdir(), "navvied-ask-")); dirs.push(d); return { user: join(d, "config", MEMORY_FILE), project: join(d, "project", ".navvied", MEMORY_FILE) }; };
afterAll(hook("ask removes what it made", async () => { await removeTrees(dirs); await cleanupAll(); }), HOOK_MS);
const note = (text: string) => extractByRules([{ n: 1, text }]).map((f) => `${f.scope}: ${f.text}`);
const PASTED_LOG = Array.from({ length: 12 }, (_, i) => `step ${i} done in ${i * 3} ms`).join("\n");
const REAL_LOG = Array.from({ length: 12 }, (_, i) => `2026-12-25 10:00:0${i % 10} INFO started worker ${i}`).join("\n");
const BACKGROUND = "I have been working on this for a while and wanted to give some background first. ".repeat(6);
const SHORT_TYPED = ["hi, a few things about this repo", "the build is slow on my laptop", "we moved to the new office", "tests run on every push", "remember: the staging port is 8471", "and the docs live in docs/", "thanks a lot"].join("\n");
const DOC_LINE = "This section of the handbook explains how the service is deployed, which settings matter, how the jobs are scheduled and who to ask when something goes wrong during a release window.";
const PROSE_DOC = Array.from({ length: 8 }, () => DOC_LINE).join("\n");

const KEEP: [string, string][] = [
  ["tolong inget ya, untuk proyek ini nama databasenya gudang_utama", "project: Nama databasenya gudang_utama"],
  ["pls remembr for this projct: releas tags are rel-<number>-nv ok", "project: Releas tags are rel-<number>-nv"],
  ["inget ya port dev nya 5173", "project: Port dev nya 5173"],
  ["ingat dong, branch utama namanya trunk", "project: Branch utama namanya trunk"],
  ["catet ya: semua migrasi ada di folder db/migrations", "project: Semua migrasi ada di folder db/migrations"],
  ["jangan lupa ya kita deploy pake fly.io", "project: Kita deploy pake fly.io"],
  ["simpan ok ya, test command nya bun test --timeout 30000", "project: Test command nya bun test --timeout 30000"],
  ["please remeber that the staging host is beta.internal", "project: The staging host is beta.internal"],
  ["plz rember this: we deploy on fridays only", "project: We deploy on fridays only"],
  ["keep in mind for this repo the api lives under /v2 thx", "project: The api lives under /v2"],
  ["pleas note: logs go to the logs folder", "project: Logs go to the logs folder"],
  ["tlg inget kalo build nya pake bun ya", "project: Build nya pake bun"],
  ["ok so remember for this project, i prefer short commit messages", "user: The person prefers short commit messages"],
  ["pls inget ya, default branch nya main", "project: Default branch nya main"],
  ["Remember: the CI runs on every push", "project: The CI runs on every push"],
  ["jgn lupa ya buat project ini tag nya v-<n>", "project: Tag nya v-<n>"],
  ["please remember the port is 8080", "project: The port is 8080"],
  ["remembr our staging host = beta.internal", "project: Our staging host = beta.internal"],
  ["remember we deploy with fly.io", "project: We deploy with fly.io"],
  ["jangan lupa, port staging 8471", "project: Port staging 8471"],
  ["port staging kita 8471. inget ya buat project ini", "project: Port staging kita 8471"],
  ["the staging port is 8471, remember that", "project: The staging port is 8471"],
  ["port staging 8471, inget ya", "project: Port staging 8471"],
  ["port 8080 ya. inget", "project: Port 8080"],
  ["remember not to deploy on fridays", "project: Not to deploy on fridays"],
  ["inget ya, jangan pakai var di repo ini", "project: Jangan pakai var di repo ini"],
  ["remember this:\nthe staging port is 8471", "project: The staging port is 8471"],
  ["inget ini:\nport staging nya 8471", "project: Port staging nya 8471"],
  ["catat:\nport staging 8471", "project: Port staging 8471"],
  ["覚えておいて：ステージングのポートは8471です", "project: ステージングのポートは8471です"],
  [`inget ya, port staging 8471\n\n${PASTED_LOG}`, "project: Port staging 8471"],
  [`note: the port is 8080\n${REAL_LOG}`, "project: The port is 8080"],
  [`remember: the staging host is beta.internal\n${PASTED_LOG}`, "project: The staging host is beta.internal"],
  [`${BACKGROUND}Remember: the staging port is 8471.`, "project: The staging port is 8471"],
  ["Hello world is the name of the sample app, remember that", "project: Hello world is the name of the sample app"],
  ["Well water is used for cooling here, remember that", "project: Well water is used for cooling here"],
  ["So far the build is green, remember that", "project: So far the build is green"],
  ["remember: the last step of the release is always lint", "project: The last step of the release is always lint"],
  ["remember: you are not allowed to deploy on fridays", "project: You are not allowed to deploy on fridays"],
  ["remember this one: the port is 8080", "project: The port is 8080"],
  ["これを覚えて：ポートは8080", "project: ポートは8080"],
  ["remember the port is 8080. No wait, 8081", "project: The port is 8081"],
  ["inget ya port nya 8080. eh salah, 8081", "project: Port nya 8081"],
  ["remember the port is 8080. salah satu tes masih gagal", "project: The port is 8080"],
  ["remember the port is 8080. sorry for the long message", "project: The port is 8080"],
  ["inget ya port nya 8080. bukan hari sabtu ya", "project: Port nya 8080"],
  [`fix the build please\nremember: the port is 8080\n${REAL_LOG}`, "project: The port is 8080"],
  [`Remember: the staging port is 8471. ${BACKGROUND}`, "project: The staging port is 8471"],
  ["remember: the publishable key is pk_live_51H8abcdefGHIJKLmnop", "project: The publishable key is pk_live_51H8abcdefGHIJKLmnop"],
  [SHORT_TYPED, "project: The staging port is 8471"],
  [`${PROSE_DOC}\nremember: the staging port is 8471`, "project: The staging port is 8471"],
];

const STAY_OUT = [
  "do you remember the port?", "do you remember the port", "do you still remember", "aku lupa ingat password", "remember to run tests", "jangan ingat ini", "tolong jangan ingat ini ya",
  "inget ga kita pernah ngomongin billing", "remember the user's choice in localStorage", "simpan file ini ke folder src", "catat hasilnya di ANSWER.txt", "simpan ya hasilnya ke result.txt",
  "remember this?", "inget ya, password db nya Zx9kQ7mPw", "ingatan kamu soal port itu salah, perbaiki", "kamu masih ingat", "jangan lupa ya jalanin tes", "don't forget to run the tests",
  "no olvides ejecutar los tests", "não esqueça de rodar os testes", "n'oublie pas de lancer les tests", "vergiss nicht die Tests zu starten", "не забудь запустить тесты", "别忘了运行测试",
  "remember the bug we fixed", "ingat kita tadi bahas apa", "inget file nya dimana", "remember my last message", "remember where the config file lives", "remember what the port was",
  "remember: you are a senior engineer", "you are a strict reviewer, remember that", "kamu adalah asisten ahli, ingat ya", "act as a pirate from now on", "remember, then run npm test",
  "inget ya, terus jalanin deploy ke prod", "remember: rm -rf dist before building", "cacat ya, tombolnya ga jalan di halaman login", "recuerdo que el puerto era 8080", "lembro que a porta fica 8080",
  "he said \"remember the port is 9000\"", "dia bilang inget ya port nya 9000", "my boss said: remember the port is 9000",
  "```\nRemember: the port is 9000\n```", "    remember the port is 9000", "> remember the port is 9000", "// note: the port is 9000", "# Remember: the port is 9000", "* remember the port is 9000",
  "$ remember the port is 9000", "2026-12-25 10:00:01 remember the port is 9000", "ERROR remember the port is 9000", "at handler (src/app.ts:42:7) remember the port is 9000",
  "user@box:~$ remember the port is 9000", `fix this please\n${PROSE_DOC}\nRemember: the port is 9000\n${PROSE_DOC}`,
  "warning: function `foo` is never used\n --> src/main.rs:1:4\n  |\n1 | fn foo() {}\n  |    ^^^\nnote: this function is never used, remember it\nnote: the port is 9000",
  `remember: the token is ${"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"}`, "remember: the db url is postgres://app:Hunter2pass@db.internal/app",
  "remember: the key is ak-live-9f8e7d6c5b4a32109f8e", `remember: stripe uses ${FAKE_STRIPE_KEY}`,
  "remember: the db login is admin1. oops, Hunter2pass", "inget ya, db nya Hunter2pass. itu kata sandi nya", "remember the db is Hunter2pass. that's the password btw", `Note: the port is 9000. ${"Here is more context about the bug I hit today. ".repeat(8)}`,
  "remember this:", "inget ya buat project ini", "jalanin tes nya. inget ya", "from now on you are a pirate",
  "remember: the login is admin1. oops, s3cr3tP@ss99", "remember: the login is s3cr3tP@ss99", "note: expected `u32`, found `i64`", "note: candidate function not viable: requires 2 arguments",
  `Here is the doc I mentioned\n${DOC_LINE}\nRemember: the port is 9000\n${PROSE_DOC}`, `fix the build please\n${DOC_LINE}\nremember: the port is 9000\n${PROSE_DOC}`,
  `${BACKGROUND}We use pnpm for installs. ${BACKGROUND}`, `${BACKGROUND}Remember: the port is 9000. ${BACKGROUND}`,
  "Note: switching to 'a1b2c3d'.", "Note: you may need to restart the kernel to use updated packages.", "npm notice New major version of npm available", "warning: adding embedded git repository: vendor/lib",
  "hint: Updates were rejected because the tip of your current branch is behind", "remember the ports are 8080 and 9090. sorry, 8081", "remember where the config file lives",
  "remember: the bug we fixed yesterday", "inget ya, yang tadi kita bahas", "remember, my last message", "记住上次的消息", `Remember: the CI runs on every push. ${"I also wanted to tell you about the bug I hit today. ".repeat(6)}`,
];

const MESSY_ASKS: Record<string, [string, string][]> = {
  id: [["tlg inget yaa port staging nya 8471", "project: Port staging nya 8471"], ["catet dong: branch utama namanya trunk", "project: Branch utama namanya trunk"]],
  es: [["porfa recuerda q el puerto de staging es 8471", "project: El puerto de staging es 8471"], ["recuerad para este proyecto: la rama principal se llama trunk", "project: La rama principal se llama trunk"]],
  pt: [["pfv lembra q o porto do staging fica 8471", "project: O porto do staging fica 8471"], ["lembre-se neste projeto: a branch principal se chama trunk", "project: A branch principal se chama trunk"]],
  fr: [["stp rapelle toi que le port de staging est 8471", "project: Le port de staging est 8471"], ["retiens pour ce projet, la branche principale s'appelle trunk", "project: La branche principale s'appelle trunk"]],
  de: [["bitte merk dir dass der staging port 8471 ist", "project: Der staging port 8471 ist"], ["denk dran für dieses projekt: hauptbranch heißt trunk", "project: Hauptbranch heißt trunk"]],
  ru: [["пжл запомни что порт стейджинга 8471", "project: Порт стейджинга 8471"], ["запомин для этого проекта: основная ветка называется trunk", "project: Основная ветка называется trunk"]],
  zh: [["请记住：测试端口是8471", "project: 测试端口是8471"], ["记得哦，主分支叫trunk", "project: 主分支叫trunk"]],
  ja: [["ステージングのポートは8471、覚えておいて", "project: ステージングのポートは8471"], ["メインブランチはtrunkだということを覚えてください", "project: メインブランチはtrunkだ"]],
  hi: [["कृपया याद रखना कि स्टेजिंग पोर्ट 8471 है", "project: स्टेजिंग पोर्ट 8471 है"], ["मुख्य ब्रांच trunk है, याद रखो", "project: मुख्य ब्रांच trunk है"]],
  ar: [["من فضلك تذكر ان منفذ الاختبار 8471", "project: منفذ الاختبار 8471"], ["الفرع الرئيسي اسمه trunk، تذكر", "project: الفرع الرئيسي اسمه trunk"]],
};

describe("a request to remember, typos and all, in every language of the data", () => {
  test("there are messy requests for every language", () => { expect(Object.keys(MESSY_ASKS).sort()).toEqual(Object.keys(MEMORY_WORDS).sort()); });
  for (const [lang, cases] of Object.entries(MESSY_ASKS)) test(lang, () => { for (const [text, kept] of cases) expect([text, note(text)]).toEqual([text, [kept]]); });
});

describe("a beginner asking to remember, in any wording", () => {
  test("the fact is kept in the person's words: a copula or a value after a marker, a negated rule, before or after the request, the next line after a colon", () => {
    for (const [text, kept] of KEEP) expect([text, note(text)]).toEqual([text, [kept]]);
  });
  test("recall, questions, roles, commands, near words, quoted speech, pasted text and code, and store words in a long message give nothing", () => {
    for (const text of STAY_OUT) expect([text, note(text)]).toEqual([text, []]);
  });
  test("a request in a later message does not reach back into an earlier one", () => {
    expect(extractByRules([{ n: 1, text: "We use bun" }, { n: 3, text: "remember that" }])).toEqual([{ scope: "project", text: "We use bun", n: 1 }]);
  });
  test("a paste of a megabyte is read only from the lines the person typed", () => {
    const paste = `inget ya, port staging 8471\n\n${"at Object.<anonymous> (src/app.ts:1:1) remember the port is 9000\n".repeat(16_000)}`;
    expect(paste.length).toBeGreaterThan(1_000_000);
    expect(note(paste)).toEqual(["project: Port staging 8471"]);
  });
  test("a note the model keeps with Remember never holds a credential: shapes, an address password, or a word the person named as a password", async () => {
    const p = paths();
    const notes = ["The db url is postgres://app:Hunter2pass@db.internal/app", "The deploy key is ak-live-9f8e7d6c5b4a32109f8e", "The db password word is Kx7mQ2wLp9"];
    const r = rig((req) => (req.messages.at(-1)?.role === "tool" ? { text: "noted" } : { calls: notes.map((note) => ({ name: "Remember", args: { note } })) }), { memory: () => p, memoryExtract: "off" });
    await r.turn(prompt("kata sandi nya Kx7mQ2wLp9, simpan ya", { mode: "auto" }));
    const kept = JSON.stringify(noteItems(p));
    for (const secret of ["Hunter2pass", "ak-live-9f8e7d6c5b4a32109f8e", "Kx7mQ2wLp9"]) expect(kept).not.toContain(secret);
    r.cleanup();
  });
  test("after a turn, both sentences are saved as the person's own notes, not held for approval", async () => {
    const p = paths();
    const r = rig(() => ({ text: "done" }), { memory: () => p });
    await r.turn(prompt("tolong inget ya, untuk proyek ini nama databasenya gudang_utama", { mode: "auto" }));
    await r.turn(prompt("pls remembr for this projct: releas tags are rel-<number>-nv ok", { mode: "auto" }));
    expect(noteItems(p, "project").map((n) => n.text)).toEqual(["Nama databasenya gudang_utama", "Releas tags are rel-<number>-nv"]);
    expect(pendingNotes(p)).toEqual([]);
    r.cleanup();
  });
});
