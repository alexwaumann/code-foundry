# Fork after cleanup, fork across no-record turns, quoted file tags

Three fixes from a fuzz pass, all in `internal/store/thread`.

## Fork re-creates the parent's worktree (P1)

`Fork` refused when the parent's managed worktree was gone, though
`docs/ARCHITECTURE.md` says every spawn, fork included, makes it again. Now:

- The early stat refuses only a cwd that cannot be made again (`recreatable`: checkout
  mode, no branch, outside the worktrees root), with the old `worktree …: stat` message.
- After the `--at` cut is worked out (a refused turn makes nothing),
  `ensureWorktree(ctx, parent)` makes it again. Through the parent, not the fork:
  `ensureWorktree` publishes its thread's row, and the fork has no row yet, so no half-made
  fork can show. The parent's stale `LastHeads` entry is dropped on both rows.
- After the spawn the fork's timeline gets the recreation note first, then the members'
  notes, and the on-worktree-create hook runs with the fork's id, as `startStopped` does.
- If the spawn then fails, the worktree stays made again: harmless, the parent's next
  start finds it. The Fork RPC may wait seconds on a fetch, as a send to a stopped thread does.
- Known gap, left: `ensureMembers` runs after the fork's record is in `m.recs` and may
  publish it before the spawn; a failed spawn then `drop()`s a row a watcher saw. Not
  this bug; no test showed a ghost thread.

## Fork across a turn that left no transcript record (P2)

An unavailable local command (`/exit`, `/resume`, `/permissions` under `claude -p`) writes
two `system` `local_command` records with fresh uuids and no `user` record with the
item id (checked on Claude Code 2.1.332; fixture `testdata/forkcut/unavailable.*`).
`forkCut` treated its message as "next opening not written yet" (refused forever, "try
again in a moment") and the command's own turn as "before a /clear" (wrong reason).

- A no-record user message whose turn has ended is skipped when looking for the next
  opening; with no turn end after it, it is still "not written yet".
- A turn with no records ends where the nearest earlier turn with records ended.
- Accepted: a fork from the turn before the command carries the command's two no-op
  records. Rejected: treating a `local_command` record as an opening (the `/cost` case of
  the `slash` fixture relies on it being a turn end).
- Changed test: `TestForkFromTurnRefusals`'s "next message not written yet" used two
  finished turns with no record of turn 2, which is now the no-record case; it keeps turn
  2's reply record so the message is missing on its own.
- Race accepted: a finished turn whose records Claude has not flushed yet looks like a
  no-record turn. A fork then resumes the transcript as it is at spawn time.

## A file tag whose path has whitespace (P3)

Claude Code reads an unquoted `@` mention up to the next whitespace (JavaScript `\s`), and
a quoted one, `@"…"`, whole. `rewriteFileRefs` now quotes a resolved path that has
whitespace (`unicode.IsSpace` or U+FEFF) after an `@`: a spaced file name, or a checkout
under a spaced folder. Left as before: a path with a `"` (cannot be quoted), a token
with no `@` before it (a path in prose), a dropped token (relative path).

Checked on Claude Code 2.1.332 through a dev daemon, Haiku 5.5, no tools:
`@"/…/Work Stuff/repo/my notes.md"` attached the file (a `file` attachment in the
transcript), and `@"/…/lines file.md#L2"` attached line 2 only (`range` offset 2,
limit 1). So the line suffix goes inside the quotes. The item's stored text keeps its
`cf-file://` token, so the GUI and `thread read` are unchanged.
