import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { oneLine } from "./reason.ts";

const out = process.cwd();
const child = spawn(process.execPath, [process.argv[2] ?? "web-server.ts"], { cwd: import.meta.dir, env: { ...process.env, BENCH_OUT: out }, detached: true, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
writeFileSync(".bench-pid", `${child.pid}\n`);

let said = "";
let told = "";
child.stderr!.on("data", (d) => { told += d; });
const ended = await new Promise<number | string>((done) => {
  child.stdout!.on("data", (d) => { said += d; const m = /ready (\d+)/.exec(said); if (m) done(Number(m[1])); });
  child.once("close", (code, signal) => done(signal ?? `exit code ${code}`));
});
if (typeof ended === "string") {
  console.error(`the fixture web did not start: the server ended with ${ended}: ${oneLine(told)}`);
  process.exit(1);
} else {
  writeFileSync(".bench-port", `${ended}\n`);
  child.stdout!.destroy();
  child.stderr!.destroy();
  child.unref();
  process.exit(0);
}
