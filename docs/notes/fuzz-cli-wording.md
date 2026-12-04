# Fuzz fixes: CLI wording (group R)

Six things agents and users read from the CLI that were wrong or misleading, found by a fuzz
pass. No proto change, no exit-code or JSON-key change.

## Decisions

- `thread send` with no `--id` from inside a thread is refused (`notSelfSend`, beside
  `notSelf`), exit 2. The context default is the sender itself, and a message to itself
  arrived as the user's (no thread note, no reply mark). An explicit `--id <own id>` still
  sends, and so does every GUI call (`ActiveView` set). Not refused in the store: `/compact`
  sends with `ByThreadID == id`.
- `thread read` / `thread items` label a message another thread sent `thread <id>:` instead
  of `you:`. A self-send keeps `you:`, a wake keeps `wake:`. The id, not the name: the
  formatter is pure over the items, and the id is what the next command takes.
- Waiting reasons split the count. A pending wait target is a `child thread` only when the
  waiting thread created it (`CreatedBy`), else a `thread`: "waiting on 1 thread",
  "waiting on 2 child threads and 1 thread". A lead waiting on its own workers reads exactly
  as before, so old persisted reasons still parse, and `ParseWaiting` matches whole nouns
  ("thread" does not take "child thread"). `WaitingOn` (Ember's "working") counts both. The
  GUI's `lib/waiting.ts`, the mock's `liveCount.ts` and `ember.ts` follow the same grammar.
  The restart notice's "your child threads" belongs to another change and is not touched.
- Project not-found errors go through `errNoProject` / `errNoWorktree`, which read as a
  sentence once the CLI and GUI strip "not found: " (`no project "nope"`). The CLI's
  stripping is unchanged.
- `requireFolder` runs after `requireGit` in `CreateWorktree` and `DeleteBranch`: a project
  whose folder is gone is FailedPrecondition "<name>'s folder is gone (<path>); move it
  back, or remove the project and add it where it is now", not "invalid branch name" from
  git's ref check failing in the missing folder. Other stat errors fall through to git.
- The CLI makes an id arg written as a relative path (`.`, `..`, `./x`, `../x`) absolute,
  as it does path args. Only the project resolver takes a path for an id, and it matches one
  only when absolute. Project args that are plain strings (`thread new --project`,
  `workspace create --projects`, ...) are not id args and still do not resolve `.`.
- The guide's contract lines say what the CLI does: exit 1 for failed, timed out, not found
  or refused; 2 for bad usage; some `--json` answers are snake_case. The guide sits at its
  11,000-byte budget, so the wording is terse.

## Gotchas

- Thread store tests that build a parent and a child with `e.stopped` had no `CreatedBy`,
  so their waits now read "thread". They call `e.adopt(parent, child)` (persisted, so a
  restart keeps it) before subscribing; `TestWaitingRule` takes `peers: true` for rows
  whose threads are not each other's children (a cycle of `CreatedBy` would be odd).
- A dev drive's `DRIVE_HOME` under a long scratch path did not come up; the default
  `/tmp/cf-drive.*` home did.
