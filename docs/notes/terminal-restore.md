# Terminals come back after a daemon restart

When the daemon restarts (an update, a crash, a reboot) every shell ends with it. Until now the
layout glue's start sweep then closed their tabs (`shell-6-lifecycle.md`: "Restart: no terminal
survives a daemon restart, so the sweep closes their tabs. Bringing them back as fresh shells, as
after a snooze, is a possible follow-up"). Now a shell's tab stays where it was and gets a fresh
shell in the folder the old shell was last in. Quitting the window never stopped the daemon, so
that case needed nothing.

## What was agreed

1. Save as it changes: per shell terminal that has a tab or a quick slot, its last folder and the
   command in its foreground, written when they change (debounced), so a crash is covered too.
2. Reopen: at start, the tab of a shell the old daemon took with it is kept and pointed at a fresh
   login shell (the argv `fresh` uses) in the saved folder; the thread's checkout (a free shell:
   the home directory) when that folder is gone.
3. Two tiers: tabs open in the current space, and the open quick terminal of a thread shown there,
   start at once; everything else starts when first shown. Many threads never start dozens of
   shells at once.
4. Nothing re-runs: a command that was in the foreground becomes the existing "Run again" line; a
   shell at its prompt comes back with no line.
5. Not restored: action runs, plugin terminals, terminals of a removed thread or worktree, a
   terminal the user closed, a shell that had exited. No output, history or environment.
6. Snoozed threads' terminals come back lazily (when the thread wakes and they are shown); an
   archived thread's do not (archive drops them from the layout, as before).

## Where it lives, and why

| Where | Holds |
| --- | --- |
| `internal/db/migrations/0071_terminal_restore.sql` | a new table, `terminal_restore`: terminal id, labels (JSON), cwd, foreground, updated_at |
| `internal/termsave` | the table's `Load` and `Write` (upserts and deletes in one transaction); no rules |
| `internal/daemon/layout_restore.go` | the glue's side: what is saved, what waits, when it starts, where |
| `internal/daemon/layout.go` | hooks: options `Saves`/`SaveDelay`, the loop's save timer, the sweep skipping what waits, the final write at stop |
| `internal/layout/terminals.go` | `ReplaceTerminal.Ran` and `SetQuick.Ran` (Go only) |

- **A small table, not the layout.** The facts are sampled (`facts.go`: after output, then at 1s
  and 4s): a `cd` or a job starting would otherwise be a layout commit, a new rev and a delta to
  every window, for state no window draws. And a quick shell's id is not in the layout at all
  (`Quick` holds only open, height and ran). The restore itself reuses the layout: the tab keeps
  its id and place and is retargeted with `replace_terminal`, as a reset or an older snooze's
  restore does.
- **Keyed by the terminal id the tab names.** A row is the old terminal's id, its labels (shell,
  free, quick, its thread and worktree), its folder and its foreground. After a restart, a held
  terminal (`core.Holds`: an open tab, or a remembered running tab of a closed or snoozed thread)
  that is gone and has a row waits; one with no row (an action run, a plugin terminal) is swept as
  before. A quick shell's row waits when its thread's quick terminal is drawn open and has no shell
  (the newest row per thread wins).
- **The glue writes, not the terminal store.** The terminal store is program-agnostic and has no
  database; the glue already sees every terminal and layout event and knows what the layout holds.
  On a shell's event or a layout commit it marks the table dirty; a second later (`saveDelay`, a
  throttle, not a sliding debounce, so a chatty shell is still written every second) it lists the
  terminals and writes the difference from what it last wrote: rows for running shells the layout
  holds and for quick shells, plus the rows of what still waits; deletes for the rest. The minute
  sweep writes too, for events the bus dropped. `stop` writes once more: the daemon stops the glue
  before the terminal store, so a clean stop saves the shells as they were.
- **When a waiting shell starts.** At start, every waiting tab open in the current space and the
  quick terminal of a thread whose tab is the front tab of an expanded pane there. Then, after each
  commit (and each sweep), a waiting tab that is the front tab of an expanded pane of the current
  space, and a quick terminal whose thread's tab is. A switch to another space, bringing a tab to
  the front, opening a closed thread (its remembered tabs come back as tabs) or a snoozed thread
  waking (`set_snoozed` puts its tab and set back) all arrive as commits. What the layout stops
  holding meanwhile (the tab closed, the thread archived, the quick terminal closed) stops waiting.
- **Where it starts** (`restoreSpec`, a table test): a thread's shell in the saved folder if it is
  still a folder, else the thread's checkout, labelled as the thread's shell now; none (the tab
  closes, or the quick terminal is drawn closed) when the thread is gone, being removed, has no
  checkout or its checkout is not on disk, which is what the reaper would end. A thread-less shell
  keeps its saved labels (a stale `replaces` dropped): a free shell falls back to the home
  directory; a worktree shell to its worktree, and gets none when that is gone.
- **"Run again".** `replace_terminal` and `set_quick` got a `ran` field that sets the tab's
  `ran` param or `Quick.Ran`, which the GUI's `RanLine` already draws (Run again, Dismiss). It
  is set only when a command was in the foreground, so a shell at its prompt has no line. It is not
  in the proto: only the daemon restores, and no client has a reason to send it; the converters
  leave it empty. A `ran` left from an earlier restore stays until the user runs or dismisses it.
- **No GUI change.** The line says "Last command" and the command; it shows no folder, so its
  wording is left alone, as agreed. The tab's name and the quick terminal's header already show
  the new shell's folder. A waiting tab in another space draws as a terminal with no shell for the
  moment it takes the daemon to start one when shown.
- **No migration of data.** The table is new; a database from the previous version has no rows and
  restores nothing on its first start, exactly as before. The way back from 0061
  (`internal/db/wayback/0061_layout.sql`) drops it too.

## Gotchas

- **The sweep must not judge what waits.** `gone` and `quickGone` return early for a waiting
  terminal or quick terminal, or the start sweep would close the tab before its shell starts.
- **A second restart before a waiting tab is shown** keeps its row (it is in what the glue wants),
  so it still comes back. `TestLayoutGlueRestoreWaitsUntilShown` restarts twice.
- **A crash loses at most the last second** of facts. The SIGKILL run below shows the rows written
  by the throttle alone are enough.
- **The scratch home must be short**: the daemon's socket path is limited to 103 bytes on macOS, so
  `mktemp -d` under a long scratch directory fails; the run used `/tmp/cfr.XXXX`.
- **The terminal fake numbers ids from 1** in every instance, so the restart tests give the second
  "daemon" its own prefix (`terminaltest.Fake.IDPrefix`).

## Tests

- `internal/termsave`: write, update, delete and load; `Same`.
- `internal/layout`: `TestTerminalRestoreRan` (the `ran` fields on an open tab, a remembered
  tab, the quick terminal; none leaves them be).
- `internal/daemon`: `TestLayoutGlueRestartRestoresShells` (clean and crash: tabs in the current
  space and the shown quick terminal at once, in their folders, with `ran` only where a command
  ran; an action run's tab and an exited shell not restored; rows follow the new shells),
  `TestLayoutGlueRestoreWaitsUntilShown` (another space on switch, a background tab when brought
  to the front, the quick terminal with its thread, a closed thread's tab on open, a snoozed
  thread's on wake, rows kept across a second restart), `TestLayoutGlueRestoreForgetsWhatWentAway`
  (archived, closed before shown), `TestRestoreSpec` (15 cases). Ran with `-race -count=5`.
- `internal/db`: the way-back test covers the new table.
- No GUI file changed, so no vitest or e2e test and no screenshots.

## End to end with the built binary

`make build`, then `code-foundry daemon --dev` on `CODE_FOUNDRY_HOME=$(mktemp -d /tmp/cfr.XXXX)`
(`/tmp/cfr.qmjC`), started in the background and stopped by its PID each time; the scratch home was
removed afterwards. A no-project thread's checkout is the home directory. The daemon logs had no
warning or error.

```
$ code-foundry thread new --no-project --name Restore one --created-by=
created thread Restore one (s-fee9b63264a5) in /Users/alex (no project)
$ code-foundry thread open s-fee9b63264a5
opened thread s-fee9b63264a5 as tab t-3hzpexoo in pane p-cu4zrww5 of space sp-vz7hgqzs
$ code-foundry terminal new --context-thread s-fee9b63264a5
created terminal t-3334d8680e74; tab t-lcvbaf7t in pane p-5rrb5ua7
$ code-foundry terminal new --context-thread s-fee9b63264a5
created terminal t-4ceb7c1885aa; tab t-j42zrje3 in pane p-5rrb5ua7
$ code-foundry terminal quick s-fee9b63264a5 --open
opened thread s-fee9b63264a5's quick terminal t-4ac7e340e6ca (started)
$ code-foundry terminal new-free
created terminal t-c3c6393a0dfd in /Users/alex; tab t-7d5a75gh in pane p-5rrb5ua7
$ code-foundry terminal rerun t-3334d8680e74 --command cd /tmp/cfr.qmjC/work/sub
ran cd /tmp/cfr.qmjC/work/sub in terminal t-3334d8680e74
$ code-foundry terminal rerun t-4ceb7c1885aa --command sleep 600
ran sleep 600 in terminal t-4ceb7c1885aa
$ code-foundry terminal rerun t-4ac7e340e6ca --command cd /tmp/cfr.qmjC/work
ran cd /tmp/cfr.qmjC/work in terminal t-4ac7e340e6ca
$ code-foundry terminal rerun t-c3c6393a0dfd --command cd /tmp/cfr.qmjC/work
ran cd /tmp/cfr.qmjC/work in terminal t-c3c6393a0dfd
$ code-foundry space new --name Later --focus
new space sp-q57qk26f "Later"
$ code-foundry terminal new-free
created terminal t-24368abbfb20 in /Users/alex; tab t-mcsguayc in pane p-lkau7ddq
$ code-foundry terminal rerun t-24368abbfb20 --command cd /tmp
ran cd /tmp in terminal t-24368abbfb20
$ code-foundry space switch sp-vz7hgqzs
switched to space sp-vz7hgqzs "Main"
$ code-foundry terminal list
ID              STATE    CWD                             RUNNING    LABELS
t-3334d8680e74  running  /private/tmp/cfr.qmjC/work/sub  -          kind=shell project= thread=s-fee9b63264a5 worktree=/Users/alex
t-4ceb7c1885aa  running  /Users/alex                     sleep 600  kind=shell project= thread=s-fee9b63264a5 worktree=/Users/alex
t-4ac7e340e6ca  running  /private/tmp/cfr.qmjC/work      -          kind=shell project= slot=quick thread=s-fee9b63264a5 worktree=/Users/alex
t-c3c6393a0dfd  running  /private/tmp/cfr.qmjC/work      -          kind=shell
t-24368abbfb20  running  /private/tmp                    -          kind=shell
$ code-foundry layout show
rev 8, laid out in 1180x820
space sp-vz7hgqzs "Main" (current) (default: threads with no space live here)
  row s-ilzasafz [0.70 0.30]
    pane p-cu4zrww5
      * t-3hzpexoo thread s-fee9b63264a5 "Restore one"
    pane p-5rrb5ua7 (focused)
        t-lcvbaf7t terminal of s-fee9b63264a5 "Restore one" terminal t-3334d8680e74
        t-j42zrje3 terminal of s-fee9b63264a5 "Restore one" terminal t-4ceb7c1885aa
      * t-7d5a75gh terminal terminal t-c3c6393a0dfd
space sp-q57qk26f "Later"
  pane p-lkau7ddq (focused)
    * t-mcsguayc terminal terminal t-24368abbfb20
threads
  thread s-fee9b63264a5 "Restore one" in space sp-vz7hgqzs, quick terminal open
$ sqlite3 $CODE_FOUNDRY_HOME/db.sqlite "SELECT terminal_id, cwd, foreground FROM terminal_restore"
t-24368abbfb20|/private/tmp|
t-3334d8680e74|/private/tmp/cfr.qmjC/work/sub|
t-4ac7e340e6ca|/private/tmp/cfr.qmjC/work|
t-4ceb7c1885aa|/Users/alex|sleep 600
t-c3c6393a0dfd|/private/tmp/cfr.qmjC/work|
$ kill -TERM <daemon pid>      # the PID started above
# daemon stopped with SIGTERM and started again
$ code-foundry layout show
rev 11, laid out in 1180x820
space sp-vz7hgqzs "Main" (current) (default: threads with no space live here)
  row s-ilzasafz [0.70 0.30]
    pane p-cu4zrww5
      * t-3hzpexoo thread s-fee9b63264a5 "Restore one"
    pane p-5rrb5ua7 (focused)
        t-lcvbaf7t terminal of s-fee9b63264a5 "Restore one" terminal t-490a38bdd156
        t-j42zrje3 terminal of s-fee9b63264a5 "Restore one" terminal t-6fe5a6c1e1c6
      * t-7d5a75gh terminal terminal t-b94dc7bc3853
space sp-q57qk26f "Later"
  pane p-lkau7ddq (focused)
    * t-mcsguayc terminal terminal t-24368abbfb20
threads
  thread s-fee9b63264a5 "Restore one" in space sp-vz7hgqzs, quick terminal open
$ code-foundry terminal list
ID              STATE    CWD                             RUNNING  LABELS
t-490a38bdd156  running  /private/tmp/cfr.qmjC/work/sub  -        kind=shell project= thread=s-fee9b63264a5 worktree=/Users/alex
t-6fe5a6c1e1c6  running  /Users/alex                     -        kind=shell project= thread=s-fee9b63264a5 worktree=/Users/alex
t-b94dc7bc3853  running  /private/tmp/cfr.qmjC/work      -        kind=shell
t-40df4f6f0c17  running  /private/tmp/cfr.qmjC/work      -        kind=shell project= slot=quick thread=s-fee9b63264a5 worktree=/Users/alex
$ code-foundry layout show --json   # the terminal tabs' params and the quick terminal
t-lcvbaf7t {'terminal': 't-490a38bdd156'}
t-j42zrje3 {'ran': 'sleep 600', 'terminal': 't-6fe5a6c1e1c6'}
t-7d5a75gh {'terminal': 't-b94dc7bc3853'}
t-mcsguayc {'terminal': 't-24368abbfb20'}        # in space Later: not started yet
s-fee9b63264a5 quick {'open': True}
$ code-foundry space switch sp-q57qk26f
switched to space sp-q57qk26f "Later"
$ code-foundry terminal list
ID              STATE    CWD                             RUNNING  LABELS
t-490a38bdd156  running  /private/tmp/cfr.qmjC/work/sub  -        kind=shell project= thread=s-fee9b63264a5 worktree=/Users/alex
t-6fe5a6c1e1c6  running  /Users/alex                     -        kind=shell project= thread=s-fee9b63264a5 worktree=/Users/alex
t-b94dc7bc3853  running  /private/tmp/cfr.qmjC/work      -        kind=shell
t-40df4f6f0c17  running  /private/tmp/cfr.qmjC/work      -        kind=shell project= slot=quick thread=s-fee9b63264a5 worktree=/Users/alex
t-77208cf8223b  running  /private/tmp                    -        kind=shell
$ code-foundry tab list
t-3hzpexoo  sp-vz7hgqzs  p-cu4zrww5  thread s-fee9b63264a5
t-lcvbaf7t  sp-vz7hgqzs  p-5rrb5ua7  terminal of s-fee9b63264a5 terminal t-490a38bdd156
t-j42zrje3  sp-vz7hgqzs  p-5rrb5ua7  terminal of s-fee9b63264a5 terminal t-6fe5a6c1e1c6
t-7d5a75gh  sp-vz7hgqzs  p-5rrb5ua7  terminal terminal t-b94dc7bc3853
t-mcsguayc  sp-q57qk26f  p-lkau7ddq  terminal terminal t-77208cf8223b
$ code-foundry space switch sp-vz7hgqzs
switched to space sp-vz7hgqzs "Main"
$ code-foundry terminal rerun t-490a38bdd156 --command sleep 900
ran sleep 900 in terminal t-490a38bdd156
$ code-foundry terminal rerun t-40df4f6f0c17 --command sleep 700
ran sleep 700 in terminal t-40df4f6f0c17
$ code-foundry terminal list
ID              STATE    CWD                             RUNNING    LABELS
t-490a38bdd156  running  /private/tmp/cfr.qmjC/work/sub  sleep 900  kind=shell project= thread=s-fee9b63264a5 worktree=/Users/alex
t-6fe5a6c1e1c6  running  /Users/alex                     -          kind=shell project= thread=s-fee9b63264a5 worktree=/Users/alex
t-b94dc7bc3853  running  /private/tmp/cfr.qmjC/work      -          kind=shell
t-40df4f6f0c17  running  /private/tmp/cfr.qmjC/work      sleep 700  kind=shell project= slot=quick thread=s-fee9b63264a5 worktree=/Users/alex
t-77208cf8223b  running  /private/tmp                    -          kind=shell
# shells before the kill: the daemon's children were five `/bin/zsh -l`, with `sleep 900` and `sleep 700` under two
$ kill -KILL <daemon pid>      # the PID started above; afterwards none of those seven processes exists
# daemon killed with SIGKILL (no final write) and started again
$ code-foundry layout show
rev 18, laid out in 1180x820
space sp-vz7hgqzs "Main" (current) (default: threads with no space live here)
  row s-ilzasafz [0.70 0.30]
    pane p-cu4zrww5
      * t-3hzpexoo thread s-fee9b63264a5 "Restore one"
    pane p-5rrb5ua7 (focused)
        t-lcvbaf7t terminal of s-fee9b63264a5 "Restore one" terminal t-4d4dd82f91f3
        t-j42zrje3 terminal of s-fee9b63264a5 "Restore one" terminal t-96f09db95561
      * t-7d5a75gh terminal terminal t-7befec9f0472
space sp-q57qk26f "Later"
  pane p-lkau7ddq (focused)
    * t-mcsguayc terminal terminal t-77208cf8223b
threads
  thread s-fee9b63264a5 "Restore one" in space sp-vz7hgqzs, quick terminal open (ran "sleep 700")
$ code-foundry terminal list
ID              STATE    CWD                             RUNNING  LABELS
t-4d4dd82f91f3  running  /private/tmp/cfr.qmjC/work/sub  -        kind=shell project= thread=s-fee9b63264a5 worktree=/Users/alex
t-96f09db95561  running  /Users/alex                     -        kind=shell project= thread=s-fee9b63264a5 worktree=/Users/alex
t-7befec9f0472  running  /private/tmp/cfr.qmjC/work      -        kind=shell
t-c8e7e3f62dbd  running  /private/tmp/cfr.qmjC/work      -        kind=shell project= slot=quick thread=s-fee9b63264a5 worktree=/Users/alex

$ code-foundry layout show --json   # after the SIGKILL restart
t-lcvbaf7t {'ran': 'sleep 900', 'terminal': 't-4d4dd82f91f3'}
t-j42zrje3 {'ran': 'sleep 600', 'terminal': 't-96f09db95561'}
t-7d5a75gh {'terminal': 't-7befec9f0472'}
t-mcsguayc {'terminal': 't-77208cf8223b'}
s-fee9b63264a5 quick {'open': True, 'ran': 'sleep 700'}
# t-mcsguayc (space Later) waits again: its row was kept

$ code-foundry tab close t-7d5a75gh
closed tab t-7d5a75gh
$ code-foundry terminal rerun t-96f09db95561 --command exit
ran exit in terminal t-96f09db95561
$ code-foundry terminal list
ID              STATE    CWD                             RUNNING  LABELS
t-4d4dd82f91f3  running  /private/tmp/cfr.qmjC/work/sub  -        kind=shell project= thread=s-fee9b63264a5 worktree=/Users/alex
t-c8e7e3f62dbd  running  /private/tmp/cfr.qmjC/work      -        kind=shell project= slot=quick thread=s-fee9b63264a5 worktree=/Users/alex
$ kill -TERM <daemon pid>      # the PID started above
# daemon stopped with SIGTERM and started again
$ code-foundry layout show
rev 21, laid out in 1180x820
space sp-vz7hgqzs "Main" (current) (default: threads with no space live here)
  row s-ilzasafz [0.70 0.30]
    pane p-cu4zrww5 (focused)
      * t-3hzpexoo thread s-fee9b63264a5 "Restore one"
    pane p-5rrb5ua7
      * t-lcvbaf7t terminal of s-fee9b63264a5 "Restore one" terminal t-9ebf8f9146de
space sp-q57qk26f "Later"
  pane p-lkau7ddq (focused)
    * t-mcsguayc terminal terminal t-77208cf8223b
threads
  thread s-fee9b63264a5 "Restore one" in space sp-vz7hgqzs, quick terminal open (ran "sleep 700")
$ code-foundry terminal list
ID              STATE    CWD                             RUNNING  LABELS
t-9ebf8f9146de  running  /private/tmp/cfr.qmjC/work/sub  -        kind=shell project= thread=s-fee9b63264a5 worktree=/Users/alex
t-b6573df81ca8  running  /private/tmp/cfr.qmjC/work      -        kind=shell project= slot=quick thread=s-fee9b63264a5 worktree=/Users/alex
$ sqlite3 $CODE_FOUNDRY_HOME/db.sqlite "SELECT terminal_id, cwd, foreground FROM terminal_restore"
t-77208cf8223b|/private/tmp|
t-9ebf8f9146de|/private/tmp/cfr.qmjC/work/sub|
t-b6573df81ca8|/private/tmp/cfr.qmjC/work|
```
