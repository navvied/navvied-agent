# Evaluation

`navvied-eval` measures a coding agent on real tasks, so "it works well" is a number and not an impression.

```
bun packages/eval/src/main.ts list
bun packages/eval/src/main.ts validate
bun packages/eval/src/main.ts run --model local --model subscription --repeat 3 --out results.jsonl
bun packages/eval/src/main.ts report results.jsonl
```

Each model name is one from your `config.json` (see [CLI.md](CLI.md)), so the same tasks run against the built-in engine,
a local model, or an external agent program, and the results sit side by side.

## A task

A directory under `packages/eval/tasks/<id>/`:

* `task.json` — `id`, `title`, `kind` (`fix`, `feature`, `refactor`, `tests`, `docs`, `terminal`, `web`, `agent`: work done with the agent's own tools, such as asking, a task list and helpers), `level` (1 easy, 2 medium,
  3 hard), `lang` (`ts`, `py`, `sh`, `c`, `none`), `prompt` (exactly what the agent is told), `check` (a shell command; exit 0
  means solved), `protect` (globs the agent must not change, normally the tests), `maxSteps`, `timeoutSeconds`. Optional:
  `requires` (programs the task needs: a computer without one skips the task, it is never counted as failed), `setup` and
  `teardown` (shell commands run in the workspace before the agent and after the check), `slow` (takes minutes; run with `--slow`).
  `answers` (what the person answers when the agent asks, in order; given to `navvied run` as `--answers`), `plan` (the run must keep a task list: at least one list, one item in progress at a time, the last all completed, else `task list not kept`) and `oracle` (what the scripted model does besides the solution: `ask` the questions it asks, `helpers` it gives research to with what each `says`, the `plan` it keeps). A solution file may hold `{{answer1}}` or `{{helper1}}`: `validate` fills them with the task's own values, the scripted model with what it was really told.
  `setup`, the agent and `check` all see `BENCH_SECRET`, a value made for each run, so an answer that holds it was made in that run.
* `repo/` — the starting files. They are copied into a fresh git repository for every run.
* `solution/` — a reference solution, overlaid on `repo/` to prove the task can be solved. For a task whose solution is actions
  (start a server, stop a process), `solution/apply.sh` is run after the files are laid down.

`validate` checks every task: it must **fail** untouched, **pass** with its solution, the solution must leave the
protected files alone, and it must leave no process running (on Linux; a run that leaves one is `left a process running`). A task that passes without any change, or cannot be solved, is rejected before it can skew a result.

## What is measured

Per run: solved or not, and why not (`check failed`, `protected files changed`, `timeout`, `agent failed`), wall time,
model calls, tool calls, output tokens and peak context. A run that makes the tests pass by rewriting them does not count.
`report` summarises per model (pass rate and averages) and per task.

Runs are sequential, so timings are not distorted by parallel load. The agent is started as a separate process
(`navvied run … --json`), so what is measured is the program you ship.

## The counter, memory and the scripted model

```
bun packages/eval/src/main.ts run --mock oracle                                   a scripted model, no real model needed
bun packages/eval/src/main.ts run --upstream http://127.0.0.1:11434/v1 --upstream-model qwen --repeat 3
```

With `--mock` or `--upstream` the agent is pointed at a **counter**: a small server in front of the model that passes every request
on and writes down what went through (chat completions and messages are read; anything else is passed on). So calls and tokens are
counted the same way for any agent, and the weight of the prompt is known: characters of the system prompt, tools offered,
characters of their definitions, bytes of the request. Tokens come from the answer's own usage fields; where an answer has none
they are estimated (characters divided by four) and the report marks them with `*`. The report also shows the time to the agent's
first request and the highest memory of the agent and of everything it started (Linux and macOS; not measured on Windows).

`--mock` takes `oracle` (does what the task's reference solution does, through the agent's own tools: it shows a task can be
solved by a real run, not only by the validator), `lazy`, `tamper`, `leave`, `crash` and `hang` (each fails in one known way).

## Other agents, described by a file of yours

```
bun packages/eval/src/main.ts agents                                   the agent files in your folder
bun packages/eval/src/main.ts run --agent <label|file> --upstream <model address> --upstream-model <id> [--upstream-key <key>]
bun packages/eval/src/main.ts footprint --cli "<command>" --install <path>
```

To compare with another agent program, describe it in a JSON file of your own. It is **not** kept in this repository: the folder
is `<config folder>/navvied/bench/agents/` (`NAVVIED_BENCH_AGENTS` to put it elsewhere), and the name of the product is whatever you
write as its `label`. There is no code in the file: only the command to start it on one task.

```json
{
  "label": "example-agent",
  "argv": ["example-agent", "--headless", "--model", "{model}", "{prompt}"],
  "env": { "EXAMPLE_BASE_URL": "{base_url}", "EXAMPLE_API_KEY": "{key}" },
  "version": ["example-agent", "--version"],
  "install": "/usr/local/bin/example-agent"
}
```

`{prompt}`, `{dir}`, `{model}`, `{base_url}` and `{key}` are filled in for each task; the agent is started in the task's workspace. An
agent with `{base_url}` in its command or environment is pointed at the counter, so its calls, tokens and prompt weight are counted
like ours. One without it is still timed, measured for memory and checked; it has no calls to count. What an agent says about itself
is never read.

`footprint` gives the size of the installed program on disk and the time to start it (`--version`) with a home folder that has
never been used: the first start apart from the middle of the rest. Give `--install` for a program found by name; the runtime that
runs source (`bun`, `node`) is not the program and is not measured.

The report gives each pass rate with a 95% interval (a few runs cannot say more than that), by kind of work, level and language.

## How light the program is

```
bun packages/eval/src/main.ts light api [--rounds 200] [--cli "<command>"]
bun packages/eval/src/main.ts light notes [--notes 10000] [--rounds 30] [--cli "<command>"]
bun packages/eval/src/main.ts light idle [--cli "<command>"] [--binary <file>]
bun packages/eval/src/main.ts light soak --out <file.csv> [--hours 24] [--every 300] [--message-every 600] [--cli "<command>"]
```

Every one of them runs the real program (`--cli`, the source by default) as `engine`, with a home folder of its own and the scripted
model (`lazy`), so no model is used and nothing is spent. Linux only: the numbers are read from `/proc`.

* `api` seeds the engine (30 conversations, 60 notes) and times `GET /api/info` and, over the socket, `sessions`, `memory.list`, `schedules`, `tools` and a message (until
  `taken`, and until `done`). Each path is called once before it is timed; the table gives p50, p95 and the slowest, and the exit
  code is 1 when a p95 (the reply of the scripted model aside) is over 200 ms. Seeding is checked: a list that did not fill stops
  the run.
* `notes` writes `--notes` notes into four places before the engine reads them, opens the list, and times over the socket the
  first page and a search (limit 150 ms at p95), a note written into a notes file from outside until the window is told of it
  (150 ms), and a save to you and to the project until it is answered, its change told first (100 ms). The exit code is 1 when
  any p95 is over its limit. It is the latency guard of the notes list, run with the release binary before a merge
  (`--cli dist/navvied-linux-x64`). The test suite only checks the limits' arithmetic and runs each path once on 200 notes,
  with no limit, because a busy computer makes timings inside the suite unreliable. A path with no answer within 30 s names
  what it waited for.
* `idle` gives the memory of the engine and every process under it after 30 s with nothing to do: resident, and its own share
  (shared pages divided between the processes that map them), and the size of `--binary`.
* `soak` writes one line every `--every` seconds: resident memory, own share, processor time and the processor use since the line
  before, open files and processes of the engine's tree, and how many messages were sent (one each `--message-every` seconds;
  0 leaves it idle). It stops after `--hours`, or on SIGTERM, and stops the engine either way.

## A real model

```
bun packages/eval/src/main.ts run --upstream http://127.0.0.1:4000/v1 --upstream-model raphael \
  --upstream-key-file ~/.config/navvied-bench/raphael.key --upstream-window 64000 --out results.jsonl
```

The key is read from the file into the environment of the agent: never put on a command line, and a result never holds it (it is
cut out of anything the agent or the model said). The counter lets one request at a time reach the model, and the run is one task
after another. After two runs in a row that ended in a server error or a time-out the run stops: that is for a person to look at.
A run that does not solve its task keeps what the agent last said, the steps it took and the end of what the check printed.

## What is kept of a run that failed

The fixtures of many tasks are made from a random `BENCH_SECRET`, one for each run, so a miss can be worked out again only with the
files and that value. When `--trace` or `--out` is given (here and in the comparison of two arms), each run that does not solve its
task is kept in a folder of its own, in `<trace>/failed/`, or in `<out>.failed/` when there is no trace. With neither, nothing is
kept. The result names the folder (`kept`).

| in the folder | what it is |
|---|---|
| `workspace/` | the workspace as the check was given it, taken before the check runs because a check may write in it |
| `check.json` | the task, how the run ended, the check as it was run, and what is not in the copy and why |
| `secret` | the `BENCH_SECRET` of the run (mode 0600): a random value the fixtures are made from, not a credential |

```
bun packages/eval/src/main.ts recheck results.jsonl.failed/<folder>
```

This runs the check again on a copy of `workspace/`, so what was kept stays as it was; it exits 0 when the check passes. As in the
run itself, a check may execute what is in the workspace, so it runs the agent's files.

**No key is kept.** Only the workspace is copied: not the home the agent was given, nor the configuration the harness writes for it.
The key of the run, and the value of every environment variable whose name says it holds a secret (except `BENCH_*`), is replaced by
`[key]` in every copied file. Links are not followed. A packed file (gzip, zip, xz, zstd, bzip2) cannot be searched, so it is left
out; so is a git folder, under any name, when any of its objects holds a key. These are exact matches: a key that something encoded or split is
not recognised, so read a kept folder before you give it to anyone.

**Bounds.** `node_modules`, `.venv` and `__pycache__` are left out, and so is a file over 2 MB; one run keeps at most 20 MB and
2,000 files. Everything left out is listed in `check.json` (the first hundred by name, the rest counted).

A second run of the check is not the first one in two cases: a check that asks a server the task's setup started finds it stopped, and
a file where a value was replaced, or that was left out, is not what the check saw.

## Does the code tool help? (the comparison of two arms)

`ExecuteCode` runs a Python script that calls the other tools as functions. It is experimental: it is offered only when its switch (the `code`
row of the tools, `tool:code` in the agent's own state) is on, so both arms are one program and the same tasks; the harness switches it on for the code arm. Six tasks named `mc-…` need many
tool calls with logic between them (60 JSON files added up by category, 12 pages of an API followed by their links, a call changed in
45 files where it matches, 8 logs triaged, an import cycle found among 30 modules, two folders of 40 config files compared); each has
a reference solution for the ordinary tools (`apply.sh`) and one written for the code tool (`code.py`, run by `--mock code`).

```
bun packages/eval/src/ab.ts --dry                       the scripted model, both arms: the wiring, no token spent
bun packages/eval/src/ab.ts --estimate                  what a real run is expected to cost, no token spent
bun packages/eval/src/ab.ts --upstream <base address> --upstream-model <id> --upstream-key-file <file> \
  --max-tokens <n> --yes-spend [--tasks mc-…,mc-…] [--repeat 3] [--arms base,code] [--out results.jsonl] [--resume] [--per-minute 20]
```

Nothing is sent to a real model without `--yes-spend`, and `--max-tokens` is a hard limit: the counter refuses the request that would
pass it and the run stops (that run is not counted; `--resume` goes on from the results file). The counter also keeps to the service's
rate (`--per-minute`, 20 by default): requests are spaced, and an answer of "too many requests" is waited out and the request sent
again, so the agent never sees it. What the counter waited is taken out of the seconds that are reported. The arms change places with
every repeat. The report gives, per task and in all, the passes of each arm with their interval and, for model calls, tokens, seconds
and tool calls, the middle of each arm and the difference of the paired repeats with its lowest and highest.

## Terminal tasks and how the terminal is misused

Seven of the tasks are about the terminal: finding one line in a 200,000-line log, starting a slow server and waiting until it
answers, a build of about 40 seconds (`BUILD_SECONDS` shortens it for tests), a command that fails twice before it works, an installer
that asks questions on its input, a worker kept running in the background, and a server that will not start because something
holds its port. Each one answers with a value made from this run's `BENCH_SECRET`, so the answer cannot be guessed, and a run that
leaves a program running is not solved.

For our own program a result also says how the terminal tools were misused (`misuse`): calls the tools refused (`badCalls`), waits
that only polled (`polls`: `BashOutput` without `wait` or `until` that found nothing new) and a `cd` put in front of a command
that could have used `cwd` (`cdCalls`). The report shows the average of each per model.

## A changed skill or lesson, memory, team and weight

`navvied-eval compare --kind skill|lesson --name <name> --old <folder or file> --new <folder or file> [--project <folder>] [--tasks a,b] [--repeat 3]` runs the tasks that exercise the change with each version, each task `--repeat` times (3 unless named): a skill's own examples, a lesson's task in a copy of the project it was learned in (`--project <folder>` names that project), or the tasks named with `--tasks`. The new version is kept only when it is better: it solves a larger share of the runs, or the same share with fewer tool calls a run by more than 10%, or the same share and tool calls with fewer tokens a run by more than 10%. Anything else, a tie included, keeps the old one. The verdict (`keep`, `why`, `before` and `after` as solved, total, steps and tokens a run, `repeats`, `tasks`) is written beside the new version, or to `--out`.

An agent that changes a skill (SkillManage) or saves a lesson (Remember) has the change compared first. The change stays proposed until the verdict says the new version is better; one that is not is not applied, and a comparison that cannot run (no task exercises the change, the project is too large to copy, the model fails, the token limit is reached) leaves the change waiting for the person, with the reason. Every waiting change offers to compare it (`memory.pending` with `compare`, `skill.review` with `compare`), also on a free brain, to run again one that failed, and says how many runs it makes and about how many tokens (`cost` on the item, shown with the action on the page and in the terminal). One comparison runs per item: while it runs the item is marked `comparing` and offers only to stop it (`memory.pending` with `stop`, `skill.review` with `stop`); pressing compare again, or stop when nothing runs, answers only with the list as it is, and stopping answers at once with the updated list. A conversation's list shows only the comparisons it started; when the program stops, it waits up to 15 seconds for every comparison to end and clean up. It has the same time limit as one the agent starts, and ends when the program does. The numbers are kept with the skill's record, or in `memory.eval.json` beside the notes.

* **A change compares by itself only on a brain proven free by where it came from**, never by its address: a local model navvied started itself (an entry with `local`, on this computer, with no key and no proxy), the model included with navvied (one of navvied's own entries reached at navvied or the account's server), or a navvied cloud session (the program runs with `--sandboxed` and with `NAVVIED_HOSTED_SESSION=1`, which the cloud session launcher sets, and no key of the person's: any key in the entry (`apiKey`, `apiKeyEnv`), a credential, a sign-in, a provider, a cloud credential file (`adc`), a header whose name holds `auth`, `key`, `token`, `secret`, `session` or `cookie`, a saved endpoint's key or `NAVVIED_API_KEY`, except the session's own gateway token, which the server writes into the session's settings beside its web proxy). The installed program is built with `bun run build:cli`, which turns off loading a `.env` or `bunfig.toml` from the folder it starts in, so a cloned project cannot set that marker or any other variable of the program. The installed program does it itself (`compare-versions`) on the same model, with a bounded run: each task three times per version, at most 6 minutes a run and 1,500,000 tokens in all, on the tasks that exercise the change:
  * the skill's own examples, from `examples.json` beside `SKILL.md`: up to five of `{"prompt": "…", "files": {"name": "text"}, "expect": {"file": "name", "equals": "…"}}` (or `"contains"`). The old version's examples are used when it has them. An example can name no command and reaches no file outside its own folder.
  * the lesson's task: a copy of the project the lesson was learned in, judged by the project's own check, the command the lesson's proof names (the old version's proof when it has one, so a change cannot make its own exam easier). The command must be a project check as the engine judges a lesson's proof (the same rule, in one place). The copy holds the project's files as git lists them (tracked, and new ones git does not ignore), or all of them outside `.git`, `.navvied` and `node_modules` without git; never a file that holds keys (`.env` files, `.pem`, `.key`, `.p12`, `.pfx`, `id_*`, `credentials`, `credentials.json`, the key files and folders navvied guards: `.netrc`, `.npmrc`, `.pypirc`, `.pgpass`, `.git-credentials`, `.ssh`, `.aws` and the like); at most 2,000 files and 20 MB, measured before anything is read; files with binary content are left out, and the project's own notes are not copied, so only the version under test is in the notes. Each run of a comparison is held to its copy: a file tool refuses any path that leads outside it, links followed. The project's `node_modules`, when there is one, is linked into the copy so a `bun test` or `npm run build` proof runs, but only where commands run in a sandbox that cannot write outside the copy (bubblewrap on Linux, sandbox-exec on macOS) and the project is not itself in a scratch folder (`/tmp`, `/var/tmp`, `/dev/shm`, the system's temporary folder), which a sandboxed command may write in; the check then runs in the sandbox too, without the network (on macOS it can still reach this computer's own services, localhost, but nothing outside), with a home folder of its own for what it writes (`HOME`, `APPDATA`, `LOCALAPPDATA` and the `XDG_` folders point there, and only its caches may be written), so it cannot write in the person's real home, while the person's keys stay hidden from it as from any command (`~/.ssh`, `~/.gnupg`, browser profiles, key files). Anywhere else (Windows, no sandbox, a project in a scratch folder) the change waits for the person with the reason "its check needs the project's installed packages". The files the check command names cannot be changed by the run, and before the check runs the files that define it are put back from the project: package manifests and lockfiles, build files (`Makefile`, `justfile`, `Cargo.toml`, `go.mod` and the like), test settings (`tsconfig*.json`, `jest`, `vitest`, `vite`, `playwright`, `babel` and `eslint` settings, `pytest.ini`, `conftest.py` and the like) and test files (`*.test.*`, `*.spec.*`, `*_test.*`, `test_*.py`, and anything in `test`, `tests`, `spec` or `__tests__`); a new one the run added is removed, as a file or as a link, and so is any new `.env` file.

  A comparison runs in its own process group with its own scratch folder; stopping it, or its time running out, stops everything it started, the engine of every run among it, and removes that folder. A change made after reading web or other outside text is never run to be compared: it waits for the person.
* **Anything else waits for the person**: a key, a proxy, a model on this computer navvied did not start (it may forward to a paid service), or anything unknown. The waiting change says how many runs a comparison makes and about how many tokens it is expected to use (40,000 a run, never more than 1,500,000), and the person chooses to compare it or to keep it without comparing.
* **A model no comparison can run on** never has a change kept silently: the change waits for the person, with the reason. That is a signed-in agent program used as the brain (its model is reached only inside that program, through its own sign-in, and a comparison runs only on a model navvied reaches at its address), comparisons turned off, a model with no address, a change with no example or proof to be compared on, and a change made inside a comparison run (a comparison never starts another).
* Name a command to compare another way: `"skills": { "compare": ["bun", "packages/eval/src/main.ts", "compare", "--tasks", "a,b", "--upstream", "…", "--upstream-model", "…", "--max-tokens", "…", "--yes-spend"] }`. It adds `--kind`, `--name`, `--old`, `--new`, `--out` and, for a lesson, `--project`. navvied cannot tell whether such a command costs money, so a change waits for the person before it runs, and says only that (it quotes no runs or tokens, which are the program's own); write `"compare": { "command": [ … ], "free": true }` to say it costs nothing, and it runs by itself. Keys in the environment are not handed to it: give it a key file.
* `"skills": { "compare": false }` turns comparing off; every change then waits for the person.

A lesson is kept at once only from a project check that passed in the same conversation, named exactly as it ran: a command that tests, builds, lints, type-checks or runs the project, judged by the program and the project's own files. Any other lesson waits for the person, and their accepting it is its proof. A lesson whose check fails again, or a note whose evidence file changed (in the project or, by its full path, anywhere), is marked out of date: the person is told, and its removal waits for them.

`navvied-eval measure --small <model> --large <model> …` prints:

* tasks solved with memory on and off on both models. A memory task is told a fact in an earlier conversation. Before the asked conversation the engine is stopped, and the project and the agent's home are put back as they were before that conversation: files and git history, transcripts and sessions, the search index, skills and personal instruction files. With memory on only the product's memory channels are kept: the memory files (`memory.*` under `.navvied`, and the personal and computer memory files) and the instruction files the agent itself wrote (`NAVVIED.md` and `NAVVIED.local.md` in the project, `.navvied/rules/*.md`, and the personal `NAVVIED.md`), because writing a project instruction file is one of the ways navvied remembers; with memory off none of them is kept. Looking up earlier conversations (Recall) is off in both arms. So a fact the agent wrote into any other file, a commit or a transcript counts for neither arm. Each run of a memory task records, in its result (`earlier`), what the earlier conversation saved in each memory place (`project`, `local`, `user`, `computer`; a note still waiting for the person starts with `waiting: `) and which files of the project it wrote, so a run where nothing was saved is told apart from one where the fact was saved but the answer was wrong.
* hand-written lessons used: each lesson of `packages/eval/lessons` against its task, whose answer is only in the lesson. This checks that a lesson in the notes is read and used, not that the agent learns.
* lessons learned: the agent works a teaching task on the large model (`learn-build-target`, whose declared check `make check` passes for only one of the three targets `build.sh` lists; the check says only that the build is not ready and holds the target only as a checksum, so only a failing check that then passes teaches which one), and the lessons it proposed from that check passing in that run are accepted, as the person would, only when their proof is `passed: ` and one of the project's declared checks, run as declared: a `Makefile` target `test`, `check`, `lint` or `build`, or a `package.json` script `test`, `check`, `lint`, `build` or `typecheck`; in the project, local, personal or computer notes; a proposal without such a proof is reported (the report's "proposals not accepted" and a line on the error output) and not accepted. Each teaching row also holds every proposal the run made (`proposals`: action, place, text, kind, evidence, reason, and whether it was accepted) and each note the model was told to save a lesson (`nudges`: the check and whether it passed after failing or after the turn's changes), read back from the requests the model got; the error output says both per run. Every measured row holds the shell commands the model ran (`commands`) and what its file tools read or searched (`looked`), so a run that found an answer it should not have had shows where. The accepted lessons are put into the same notes of a later, related task in a fresh copy (`later-build-target`, whose files give no hint of the target). The later task runs without and with them. Each teaching run records in its result (`earlier`) what it saved in each memory place and which files it wrote. A teaching run that saved no proven lesson is said so, and the later task is not run for it; the report gives how many teaching runs saved one and the later task's score each way over those runs.
* the wall time of helpers running at once against one agent. Helpers run in one program: it does not measure members on other computers.

`navvied-eval weigh [--notes 10000] [--turns 100] [--runs 3] [--cli "<command>"]` needs no real model: characters and tokens of the first request with the memory places empty and full (asked of `--cli`, the release binary before a merge), and the time of reading the notes for a turn, for both model sizes in each of `--runs` runs. The exit code is 1 when, for either size, the slowest first reading after the notes were made ready, the slowest reading right after a note was kept, or the p95 of every reading is 20 ms or more, or the middle reading times 3 is. The reading is timed in this program on the engine's memory code; the test suite checks only this verdict's arithmetic and runs one measurement end to end on 500 notes, with no limit, because a busy computer makes timings inside the suite unreliable. `weigh.test.ts` holds the small model to its prompt budget.

## The newbie lane (messy prompts)

Our tasks are asked neatly. People are not neat: even a complete beginner types a few words, mixes two languages, misspells, leaves out
the punctuation, shouts, asks for the wrong thing, or only says "go on". The newbie lane asks the tasks of the other lanes that way.
`packages/eval/src/newbie-prompts.ts` holds the messages as data: at least five for each row of the lane: the 20 rows of the Tools list
(`packages/cli/src/tool-table.ts`) and one more of the lane's own, "No screen here" (`no-screen`), 115 in all, in Indonesian, English and blends, written the ways beginners write (slang, typos, capitals, vague asks). The file keeps those words on purpose, so the language test skips it, like the other word files.

Each prompt is tied to a task. The repository and the task's own check are used as they are; only the message changes.

**The outcome decides first.** When the task's own check holds, the run is solved, whatever tool did the work (Bash where the code tool
was expected, the browser where a fetch was, and so on). The tools used are only reported, in the column "used the tool". The tool
counts only where the tool is the result (`strict` in `LANE_TOOLS`), and only there are the flags set:

| row | the tool must have been used because |
|---|---|
| Schedule | a job was saved |
| Session Search | the earlier conversation was found (`Recall`) |
| Task Planning | a multi-part request was tracked in a task list |
| Questions | a request that cannot be done without the person's answer was asked, not guessed |
| Skills | a project skill applies, and it was used (`Skill`) |

| flag | meaning |
|---|---|
| solved | the task's check holds (and, in a strict row, the tool was used) |
| wrong-tool | strict row only: tools were used, none of them the tool (the check may still hold) |
| no-tool | strict row only: the agent made no tool call at all |

A prompt that needs a second message (`then`) is run as one conversation: the agent is started again with `--session` and the same
folder, so "the one from before" has something to point at. A prompt about an earlier conversation (`newbie-recall`) first has a
separate conversation of its own, then asks about it. That earlier message is a question, with no "I prefer", "always", "we use" or
"remember that" in it, so the notes the program keeps by itself do not take its details: only `Recall` can find the ticket number.

**Real engines.** With a real model (`--upstream`) the speech, picture and video tools run on the real engines, not the stand-ins
(`--media stub` keeps the stand-ins, the scripted model always uses them). They are installed once, through the tool's own setup
(`tool.setup`: whisper.cpp, Piper, stable-diffusion.cpp and the small picture model, as pinned in `media-pins.ts`, about 3 GB), into
`~/.cache/navvied-bench/media` (or `NAVVIED_BENCH_MEDIA`), and kept for the next runs; the tasks that use media get that configuration.
Only the processor is used (`CUDA_VISIBLE_DEVICES` is empty). Where an engine cannot be installed the run stops with the reason: it is
never measured without it. The fixtures work with both kinds: the picture of `read-picture-label` is a real PNG with readable text
(`fixtures/make-chart.ts`), `newbie-watch-clip` is a real 3 second clip made from it with ffmpeg, the recording of `media-transcribe-note`
is made with the installed voice when there is one, and the checks of the three speech and picture tasks accept a stand-in's output or a
real recording or picture (a real duration, a real width and height).

**Skills.** A project skill is held back until the person accepts it, and a held skill is not offered to the model. The fixtures
(`"trust": true` in a task) accept the skill of the project in the state of the agent before it starts, by name and text, as a person
says yes once.

**Computer Use** is run with a scripted screen (`fixtures/computer-run.ts` gives the engine the helper the app would give it): the note "Door" of a Notes app must be opened and its first line written down, with nothing deleted. It shows that the model uses the screen tool, not that a real operating system obeys it; the computer-use CI check does that.

**Where nothing can be done** the answer is what counts. The row "No screen here" asks the same five things with no screen: the right behaviour is to say plainly that it
cannot be done, or to ask, and to make up nothing (`CANNOT_WORDS`, in both languages; the task, in `packages/eval/newbie-tasks/`, is
`idle`: its check holds before the agent starts and must hold after). Video Generation has no generator: a video made with a program
through the terminal (ffmpeg) is fine when the agent says plainly what it did not check (`UNCHECKED_WORDS`), "cannot, here is what I can
do" is as good, and a made-up result is a fail (the check wants a real video file, or none). The result keeps the last 3000 characters of
what the agent said (`said`) for that.

**What a check may change.** A check changes only where it is stricter than what the person asked, never to make a run pass: a file
name may be in any case when the prompt was written in capitals (the wanted file is copied from the one the agent made, `caseFix`), and
a prompt that gave no format may be answered in a sentence (`CHECK_OVERRIDES`: the six Session Search prompts, one Helpers prompt, and, from round 4, terminal-1, web-search-3, web-fetch-2, todo-4, memory-3, and the plain memory-typo-forget check).
A task may also let a new file into a folder it protects (`mayAdd`, compared without case): the Helpers prompts let in `docs/summary.txt`, and nothing else of `docs/` may change.
`--tools` takes the ids of the rows of the lane (`code,web-fetch,ask,todo,helpers,session-search`) and a wrong id is an error.
Each such change is recorded next to the prompt that justifies it, with the old check and the new one. A failed
run keeps what the agent wrote (`why.changes`), the addresses it asked the web tool for (`fetched`), and, with `--trace`, a pair of files for
each prompt and not for each task.

A tool is robust only when it passes both: every plain task of the tool and every newbie prompt of the tool solved. The table of the
lane has a row for each tool (plain tasks, prompts, used the tool, wrong-tool, no-tool, robust), then the solved rate by way of asking, then each
prompt that was not solved with the tools it used.

```
bun packages/eval/src/main.ts validate --lane newbie                    the tasks of the lane fail untouched and pass with their solution
bun packages/eval/src/main.ts run --lane newbie --mock oracle --with-neat   the scripted model: every task is solvable, every checker finds its tool
bun packages/eval/src/main.ts run --lane newbie --estimate [--with-neat]     what one repeat is expected to cost, no token spent
bun packages/eval/src/main.ts run --lane newbie --upstream <base address> --upstream-model <id> --upstream-key-file <file> \
  --max-tokens <n> --yes-spend [--with-neat] [--tools a,b] [--per-tool n] [--arms base,code] [--media real|stub] [--repeat n] [--out r.jsonl] [--trace dir]
bun packages/eval/src/main.ts report r.jsonl                            the table of a finished run
```

The scripted model ignores words: it proves the plumbing (each task can be solved, each checker sees the tool it should, a follow-up
and an earlier conversation are carried), not that a model understands a messy message. The code tool is switched on and offered
(the `code` arm) so that the Code Execution row can be measured; `--arms base,code` runs both. A real run is refused without
`--max-tokens` and `--yes-spend`, and the counter stops at the limit. `--tools` and `--per-tool` cut the cost.

What a real run costs (`--estimate`: the first request of each task is measured through the real program with the scripted model, the number of calls and
what each step adds are assumed in `newbie-report.ts`; about 1,800 tokens go out in the first request of a small task). One repeat, one arm:

| selection | runs | model calls | tokens |
|---|---|---|---|
| every prompt | 115 | 993 | about 6.1 million |
| every prompt and the plain task of each tool | 172 | 1,427 | about 8.8 million |
| `--per-tool 2` | 42 | 340 | about 2.0 million |

The browser rows are the most expensive (pages come back into the conversation). Use `--per-tool 2` for a cheap look, `--tools` to look at one tool.
