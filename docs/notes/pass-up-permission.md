# Pass a worker's permission prompt up to the user (2026-12-02)

A review of a user's sessions found workers stuck inside a tool call for good: the worker's
permission prompt woke its lead, the lead's `thread respond` was refused where the lead ran (or
the lead never answered), and nothing told the user. Workers are not in the sidebar, so the user
found it only by opening the lead, then the worker. The pass-up of questions
(`pass-up-question.md`) refused permission prompts by choice, not for safety; this lifts that
rule. Code: `internal/store/thread/passup_permission.go`, `passup_backstop.go`, the shared
machinery in `passup.go`; the GUI in `components/thread/PendingPrompt.tsx`,
`components/needs/NeedsCard.tsx`, `lib/passUp.ts`, `lib/wake.ts`.

## What was agreed

1. A worker's prompt still wakes its lead first; the lead answers it.
2. The lead may pass it up: `thread pass-up <worker> --request <id>` takes a pending
   permission request. The wake (and `thread wait`) prints that exact line under a worker's
   prompt for the thread that created it; the skill says: answer it; if your answer is refused
   or the call is not yours to make, pass it up.
3. The app passes it up itself, with no timer, when the lead ended a turn it was told of the
   prompt in and the prompt is still pending, or at once when the lead cannot take a turn.
4. Up, it looks and behaves like a passed-up question: an item in the lead's thread, docked
   above its composer, in Needs you, with the worker's own choices; the choice goes straight to
   the worker and the lead gets a wake saying what the user chose. Whoever answers first wins.
   A daemon restart withdraws it.
5. Nobody else is bothered: a prompt the lead answers never reaches the user, and the daemon
   never answers a prompt itself.
6. Nested workers go one level up, by the same rules.

## Decisions made here

- **One machinery.** A permission pass-up is a `passUp` with kind `permission` in the same
  registry (`Manager.passUps`), the same overlay, withdrawal, restart and `Respond` routing as a
  question's. Its item on the lead is a `KindPermission` item whose request copies the worker's
  (tool, input, title, description, blocked path, reason, permission suggestions) under the
  lead's `pu-…` id, with `Request.PassedUp` set (`Kind: permission`, `WorkerRequest`, `Auto`).
  The tool call id and a subagent's id stay behind: they name the worker's items. No migration
  (the item is JSON in `thread_items.data`).
- **Same choices.** The user's Allow, Allow for session and Deny (with its reason) are `Respond`
  on the worker with the same `Decision`, so Allow for session keeps the worker's rule as it
  would in its own thread. The lead's item records the same decision (`resolvePermission`).
- **The overlay** reads `permission: From <worker>: <tool> <what>` (`requestReason` of the
  item; `requestSummary` now prefixes `From <worker>: ` for any passed-up request). Needs you,
  the Dock badge and the window title count it with no new rule, as for a question.
- **The lead's wake** (`kind: answer`, `asked: permission`, `decision`, `tool`, `message`):
  "The user allowed thread "W" (s-…)'s permission prompt (passed up to them): Bash …", with
  "do not answer it again"; a denial quotes the reason as data. It is worded so it reads right
  whether the lead or the app passed it up. `lib/wake.ts` draws it "allowed", "allowed for the
  session" or "denied".
- **"Told" is `HandledThrough`.** A wake about the prompt sent to its lead records the wake
  item's ordinal (`noteTold`, in `deliverThreadWakes` after the Send). `Thread.HandledThrough`
  (`handled.go`) is the highest ordinal a turn that ended took in, and a message queued while
  Claude works counts only once that turn reads it. So "the lead ended a turn it was told in" is
  `HandledThrough >= ordinal`, and a wake queued mid-turn that the running turn never read does
  not count; the turn it starts does. No new bookkeeping in the runner.
- **"Cannot take a turn"** (`backstopDue`, a pure function, table-tested): not told yet, no wake
  to the lead queued or being sent (`subs.queues`), and the lead not in a turn (no process, or
  idle by `idleNow` on its raw status) → up at once. A lead in a turn without a wake on the way
  (it runs `thread wait`, which prints the prompt) gets until that turn ends. A lead whose
  Claude failed to start (`startFails`, its wakes held by the backoff) → up at once. Told, but
  the lead's process ended before a turn read the wake → up.
- **When it is checked**: every commit of the worker (a new prompt starts a watch) and of the
  lead (its turn ended, its process ended), every wake sent, and when the lead's wake queue
  empties (a wake dropped on the way: held, taken back, refused). One hook in `commitLocked`,
  one after the Send, one in `drain`.
- **One watch per worker**: the prompt its status names (`PendingRequestID`, the oldest). A
  second prompt asked in parallel is watched once the first is answered, when the worker's status
  names it and its lead is woken for it as today.
- **Nested.** A worker's lead that has a prompt passed up to it shows it as its own permission
  prompt (the overlay), and `pendingPermissionLocked` reads that one, so the same watch passes
  it up from there to the next lead by the same rules; the top's answer goes down through each
  `answerPassUp`. Each level names its own worker ("From mid: Write …"): the user sees the thread
  it created, as with every pass-up.
- **Archived or removed lead**: nothing. Archiving cascades to the workers (their prompts end
  with them); a removed lead leaves its workers in the sidebar (`inSidebar`), where their own
  prompts are visible.
- **Who passed it up** is shown: `PassedUpQuestion.by_app` (Go `PassedUp.Auto`), and the card's
  line reads "<worker> asks. Passed up by the app: this thread did not answer it." or
  "<worker> asks. Passed up by this thread." A permission card's title says what the call does,
  so the worker's name goes on the line rather than in the title (a question's title names it).
- **Paths and mode are the worker's** in the docked card and the Needs you card (relative paths
  against its checkout, its permission mode's hint).
- **Proto**: `PassedUpQuestion.by_app`, `PassUpQuestionResponse.permission`; comments widened.
  The message keeps its name (renaming is churn on the wire for nothing).
- **The CLI**: `thread.pass-up`'s title is "Pass a Request Up to the User"; without `--request`
  it takes the oldest pending question or permission prompt, else the open ask. `PassUpRule` and
  `reference/wakes.md` carry the new sentence; `reference/patterns.md` §5 points at it. The
  orchestrate SKILL.md's pointer line is unchanged: its body is at its budget, and the wake
  prints the command anyway.
- **Also fixed**: `PassUp` read the worker's record after releasing `m.mu` (a race the new
  tests found under `-race`).

## Differences from the brief

- "Counted in the bell": the top bar's bell lists notifications, and no thread ask is one
  (questions passed up are not either). A passed-up prompt is counted exactly where a passed-up
  question is: Needs you, its count, the Dock badge and the window title.
- An archived lead gets nothing passed up (above): its workers are archived with it.
- The worker card's line for a worker whose prompt is passed up reads "asks you", as for a
  question (`withPassedUp`); in its "needs" state it read "needs you".

## Tests

- Go (`passup_permission_test.go`): `TestBackstopDue` (every rule, incl. a queued wake the
  running turn did not read, a later turn, a process that ended, a failed start, `thread wait`);
  no wake reaches the lead (up at once, item, overlay, pending, no wake, the lead refused after
  the app); after the told turn ends (the wake carries the pass-up line; the item lands after the
  turn end); a lead in a turn waits for its end; a wake queued mid-turn does not count; the lead
  passes it up and the user allows, allows for the session, denies with a reason (the worker's
  control response, both items, the wake text and JSON); withdrawn when answered in the worker
  (the lead's `thread respond` and the user there are the same call), the worker closed or
  archived, and answering the withdrawn item refused; a restart withdraws it; nested.
  `passup_test.go`: the lines for a permission prompt. Commands: the verb's message for a
  permission prompt; `thread wait`'s hints (`commands_thread_wait_passup_test.go`). Skills: the
  wakes reference's rule.
- vitest: the docked card (line, worker's name and mode, the three choices running
  `thread.respond` on the lead with `pu-…`, the deny reason), the Needs you card (line, worker's
  paths, Allow), the line helper, the wake line, the API mapping, the mock scenario.
- e2e: `e2e/pass-up-permission.spec.ts` only saves the PR's screenshots (SHOTS=<dir>).

## Mock

`POST /__mock/workers?state=passup-permission`: as `needs` (s-wl-3 waits on `rm -rf dist`),
but the lead's `thread respond` was refused and its turn ended, then the app's pass-up item.
The mock's `thread.respond` on it resolves the item, sets the worker working, and lands the
`kind: answer` wake with a `[nothing new]` turn (`mock/thread.ts answerPassUpPermission`).

## End to end (2026-12-02)

`make drive DAEMON=dev` on a scratch home under `/tmp` and a scratch repository under the home
folder, every thread `claude-haiku-5-5[1m]` at medium, supervised:

- A lead told not to answer a worker's prompt. Its worker (created with `--created-by <lead>
  --notify`) asked to Write `hello.txt`; the wake started the lead's turn, the lead replied "not
  answering" and the turn ended; the app passed the prompt up at once (an item after the turn
  end, the lead under Needs you with "From Write hello: Write hello.txt"). The GUI's card read
  "Write hello asks. Passed up by the app: this thread did not answer it.", with the worker's
  supervised hint and its Allow for session. Allow: the worker wrote the file, the lead got "The
  user allowed thread "Write hello" (…)'s permission prompt (passed up to them)" and replied
  `[nothing new]`.
- A lead told the call was not its to make. Woken with the worker's prompt to Write `bye.txt`,
  it ran the printed `code-foundry thread pass-up <worker> --request <id>` line itself (its own
  Bash call waited on approval meanwhile, which held the app's pass-up back: the lead was in a
  turn). The card read "Write bye asks. Passed up by this thread." Deny with "name it
  farewell.txt instead": the worker's prompt was denied with that reason and it asked again for
  `farewell.txt`; the lead got "The user denied …" and replied `[nothing new]`.

The threads, the daemon and Vite were stopped by PID; the scratch home, the repository and its
Claude transcript folder were deleted.

## Daemon restart

Yes: new behaviour, a proto field, wake texts. No migration.
