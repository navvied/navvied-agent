# Architecture

```
   front-ends                          engine                           models
 ┌─────────────┐   commands    ┌───────────────────────┐   requests   ┌──────────────┐
 │ CLI         │ ────────────► │ session · loop        │ ───────────► │ provider     │
 │ web         │               │ tools · permissions   │ ◄─────────── │ (API, local, │
 │ desktop     │ ◄──────────── │ context · checkpoints │   streamed   │  CLI, …)     │
 └─────────────┘    events     └───────────────────────┘   replies    └──────────────┘
        └──────────── protocol (JSON lines) ────────────┘
```

## Principles

1. **The protocol is the product boundary.** Front-ends and engines depend on it and on nothing else of each other.
   Anything a user can see or do is a command or an event.
2. **Capabilities, not names.** A front-end shows a control only if the engine announced the capability (`caps`).
   Nothing branches on which model or vendor is behind the engine.
3. **Small and dependency-free.** The protocol and the engine use only the platform. A feature that needs a dependency is
   a plugin, not core.
4. **Safe by construction.** Plan mode does not *ask* the model to behave: write-capable tools are never offered to it.
   Ask mode blocks the tool until the user answers. Cancelling kills running commands.
5. **Deterministic to test.** The engine takes its collaborators (model provider, clock, file system, process runner) as
   parameters, so the whole loop runs against a scripted model in tests.

## Packages

| Package | Responsibility |
|---|---|
| `protocol` | Message types, JSON-lines codec, validation, limits. |
| `engine` | Session state, the turn loop, tools, permission modes, context accounting and compaction, session store. |
| `cli` | Terminal front-end (`navvied run`, interactive) and `navvied serve --stdio` for hosts that embed the engine. |

## Engine internals

* **Provider** — turns a conversation into a streamed model reply: text, reasoning, tool calls, token usage. One
  implementation speaks the common chat-completions API (hosted keys and local servers alike); others plug in behind the
  same interface.
* **Tools** — one file per tool; each declares its schema, whether it is read-only, a human title for approvals, and a
  `run`. Read-only tools never need approval.
* **Permissions** — `auto` runs everything, `ask` pauses on every non-read-only call, `plan` removes them entirely and
  adds a tool to present the finished plan.
* **Context** — token use is reported after every model call; when it nears the window the engine summarises older
  turns, keeping the recent tail intact.
* **Sessions** — conversation state is saved after every turn and reloaded by id.
* **Lessons proven by a check** — a lesson the model saves is always proposed to the person. It is marked proven only by
  the engine's own run of one of the project's declared checks (`declared-checks.ts`, `passed-checks.ts`): when a turn ran a
  declared check in any form, anywhere in a command, and changed the project, the engine runs that check itself once when
  the model ends the turn, confined like the person's commands, bounded by `DECLARED_CHECK_MS`, its output never shown to
  the model. The model's own runs only decide whether the engine runs it. If the engine's run passes and the files that
  define the check are as they were at the turn's start (contents, not permissions), lessons proposed earlier in the turn
  gain the proof; a turn with no lesson yet gets one note to save one and one more step. No run happens once outside text
  was read in the conversation, or when commands run elsewhere than this computer. A file a command printed counts as
  read only when it is inside the folder the conversation may use and still there.
* **Outside text** — each turn keeps what it read from outside (a page, a search, a connected service, another program's
  own web tools), the person's own words, the text of files it read and the files it wrote (`taint.ts`). Once outside
  text was read, a page may have written instructions, so the actions such an instruction would need to do harm without
  touching the project are asked about even where the mode asks for nothing, and the reason is said to the person:
  sending data to another computer (a request with a body or a changing method, a push, a copy elsewhere), changing a
  file outside the project, reading files that hold secrets, starting something for later, and a call whose arguments
  repeat a run of at least 40 characters read from outside word for word (a shorter phrase is a coincidence, not a copy).
  Copies are found by hashing every run of that size that holds enough letters and digits, then checking a hit against
  the text itself. A fetch is asked about only when its address carries data: copied from a secret or a file read this
  turn, an encoded blob, or built while the command runs; a plain GET with data in its path or query leaves as surely as
  a post. A program given inline, or a script written this turn, is asked about only when its text does one of these
  things, followed to a fixed depth so a script that runs a script ends. Writing inside the project, reading it, running
  its programs and fetching a page are not asked about: that is the work a person asks for after "read this page". The
  next turn starts again from the person's own words.
* **Saving state** — every state file is written whole beside itself and renamed over, and a change that reads first holds the
  system's lock on the file's folder. Where a file system cannot lock a folder (a network home), the lock is a file in the
  person's own private state folder instead. One state folder shared by two computers over a network is not supported: the
  locks hold only among programs on one computer. That fallback has two more limits. It is one lock for each person, so two
  people who save into one shared folder on such a file system are not kept apart. A system that runs out of locks
  (`ENOLCK`) reads the same as a file system that cannot lock a folder and can pass, so for that moment one program may hold
  the folder while another holds the file, and both save. Every state store reads by one rule: a file that is
  damaged, cannot be read or holds one wrong entry is refused as a whole, never treated as empty and never written over, so a
  damaged choice of sandbox or of where commands run stops the agent from being made. A scheduled task is marked as started
  only if it is still due while the file is locked. At the start and on each round of the timer, a run marked as running
  whose process is gone is closed with an unknown result.

## The engine, and how a view reaches it

`navvied engine` is one program per person and computer. It takes an operating-system lock in `engine-lock/` of the state folder and
holds it for its whole life, so a second one is refused (exit 75) however it is started; the system frees the lock when the program
ends in any way. Once it listens on 127.0.0.1 it writes `engine.json` in the state folder (mode 0600):

| Field | Meaning |
|---|---|
| `pid` | the engine's process |
| `port` | the port on 127.0.0.1, the same as last time unless something else holds it |
| `token` | the key, new at every start |
| `version` | the program's version |
| `protocol` | the number of the protocol it speaks (`PROTOCOL_VERSION`) |

A view reads that file and trusts it only after `GET /api/info` with `Authorization: Bearer *** answers. When nothing answers it
starts the engine detached and waits for the file; its messages go to `engine.log` in the state folder, through one keeper (every start, detached, from the autostart service or in the foreground, runs `navvied engine` under it) that reads the engine's whole error output, its own and every child's, learns each secret the engine registers over a private channel, and hides them a whole line at a time; the engine also hides the secrets it knows in everything it writes itself, a whole line at a time (its error output, every console line and an error nothing caught), so the keeper is the second layer for its own lines and the only one for its children's. The engine's standard output never reaches `engine.log`: a detached engine has none, the autostart service hands it to the system journal, and in the foreground it is the terminal; it is hidden the same way. When the keeper ends, the engine ends; a stop the engine does not answer within 10 s is followed by a kill. A program that is not
TypeScript runs `navvied engine reach`: it does the same, prints `navvied-ready {"port":N,"registry":"<path of engine.json>"}` on standard output and exits 0, or says
one sentence on standard error and exits with another code; the key is then read from `engine.json`, never from output.

Every request on the port needs the key: the socket `/ws?token=<token>` speaks the protocol of `docs/PROTOCOL.md` (a view with the
program's own key is this computer's own window), `/api/*` takes the `Authorization` header, and the page is opened as
`/?token=<token>`, after which its own files are given to the cookie that answer sets (`HttpOnly`, `SameSite=Strict`). The cookie
opens nothing but the page's files.


## Secrets in memory: known limits

A note, its title and its evidence are never stored or proposed when they hold a secret: a value with a key's shape, a value
assigned to a secret name (with up to two words between the name and the colon, such as `password wifi office:`), or any value
already hidden in the conversation. Forms with no colon and no earlier mention of the value are not caught: `pin atm 482913`,
`sandi wifi rumah Rahasia123`, `the secret word is swordfish9`.
