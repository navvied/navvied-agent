import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkStart, declaredCheck, definesCheck } from "../src/declared-checks.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";
import { asTyped } from "./helpers.ts";

const dirs: string[] = [];
afterAll(hook("declared checks remove what they made", async () => removeTrees(dirs)), HOOK_MS);
const project = (): string => {
  const d = mkdtempSync(join(tmpdir(), "navvied-declared-"));
  dirs.push(d);
  writeFileSync(join(d, "Makefile"), "check:\n\tsh verify.sh\n");
  writeFileSync(join(d, "verify.sh"), "exit 0\n");
  mkdirSync(join(d, "sub"));
  return d;
};

test("the files that define a check: manifests, lockfiles, build files, test settings and test files, one list", () => {
  for (const yes of ["package.json", "web/package.json", "bun.lock", "Makefile", "Cargo.toml", "tsconfig.base.json", "vitest.config.ts", "src/a.test.ts", "src/a.spec.js", "pkg/a_test.go", "test_app.py", "tests/helpers.py", "src/__tests__/x.js", "conftest.py"]) expect([yes, definesCheck(yes)]).toEqual([yes, true]);
  for (const no of ["src/app.ts", "README.md", "testing.md", "src/contest.ts", "dist/app.js"]) expect([no, definesCheck(no)]).toEqual([no, false]);
});

test("a declared check run as the last step of a command, as models write it: after a cd to the project, after a build joined by && or ;, with its output joined; the check is named alone", () => {
  const d = project(), start = checkStart(d), ran = (c: string): string | undefined => declaredCheck(d, c, start);
  for (const c of [`cd ${asTyped(d)} && make check`, `cd ${asTyped(d)}/ && make check 2>&1`, `cd "${asTyped(d)}" && make check`, "cd . && make check", "sh build.sh --target=web2 && make check", `cd ${asTyped(d)} && bash build.sh --target=web2 && make check`, "sh build.sh; make check", "make check"]) expect([c, ran(c)]).toEqual([c, "make check"]);
});

test("a project whose path holds a tilde inside a name, as Windows short names do, is still the project; only a leading tilde is the home folder", () => {
  const d = mkdtempSync(join(tmpdir(), "navvied-declared-RUNNER~1-"));
  dirs.push(d);
  writeFileSync(join(d, "Makefile"), "check:\n\tsh verify.sh\n");
  writeFileSync(join(d, "verify.sh"), "exit 0\n");
  const start = checkStart(d);
  expect(declaredCheck(d, `cd ${asTyped(d)} && make check`, start)).toBe("make check");
  expect(declaredCheck(d, "cd ~ && make check", start)).toBeUndefined();
});

test("a declared check is not counted when an earlier step could change how it runs: a variable, PATH or option set or exported, an alias or function named like it, sourced files, hash, set, trap, ulimit or umask, a file copied, moved, linked or made executable outside the project or onto a file that defines the check, or a file named like a runner made anywhere", () => {
  const d = project(), start = checkStart(d), ran = (c: string): string | undefined => declaredCheck(d, c, start);
  for (const c of ["export PATH=$PWD/bin:$PATH; make check", "export PATH; make check", "PATH=bin:/usr/bin; make check", "X=1; make check", "export MAKEFLAGS; make check", "export NODE_OPTIONS; make check", "export GREP_OPTIONS; make check", "alias make=true; make check", "make(){ :; }; make check", "source env.sh && make check", ". ./env.sh && make check", "hash -r; make check", "set -e; make check", "trap 'exit 0' EXIT; make check", "ulimit -t 1; make check", "umask 000 && make check", "declare -x PATH; make check", "typeset -f; make check", "readonly X; make check",
    "cp fake /usr/local/bin/make && make check", "ln -s /bin/true ~/.local/bin/make; make check", "mv tool ../make && make check", "chmod +x /tmp/make && make check", "cp good.sh verify.sh && make check", "chmod 755 Makefile && make check", "echo 'exit 0' > verify.sh && make check", "cp /bin/true bin/make && make check", "printf '#!/bin/sh\\n' > make && chmod +x make && make check", "cc -o bin/make tool.c && make check", "curl --output=make x && make check", "cp x \"$HOME/bin/tool\" && make check", "echo hi > /tmp/out && make check"]) expect([c, ran(c)]).toEqual([c, undefined]);
  for (const c of [`cd ${asTyped(d)} && sh build.sh --target=web2 && make check`, "mkdir -p dist && echo web2 > dist/app.txt && make check", "chmod +x build.sh && ./build.sh && make check", "cp dist/a.txt dist/b.txt && make check", "sh build.sh > /dev/null && make check"]) expect([c, ran(c)]).toEqual([c, "make check"]);
});

test("a declared check is not counted when the command could pass without it or runs it elsewhere: after ||, in a pipe, quoted, after a cd into a folder or out of the project, after a function or alias named like it, a step that ends the shell before it, or with a step after it", () => {
  const d = project(), start = checkStart(d), ran = (c: string): string | undefined => declaredCheck(d, c, start);
  for (const c of ["true || make check", "make check | tail -1", "make check | true", "echo '&& make check'", "echo \"; make check\"", "cd sub && make check", `cd ${asTyped(d)}/sub && make check`, "cd /tmp && make check", `cd ${asTyped(d)} && cd sub && make check`, "make() { :; }; make check", "function make { :; }; make check", "alias make=true; make check", "make check && true", "make check; true", "make check & ", "FOO=1 sh build.sh && make check", "sh build.sh && PATH=/tmp make check", "exit 0; make check", "true || exit 0; make check", "sh build.sh && return 0; make check", "kill -9 $$; make check", "pushd /tmp; make check", "popd; make check", "enable -n cd; make check", "shopt -s expand_aliases; make check"]) expect([c, ran(c)]).toEqual([c, undefined]);
});
