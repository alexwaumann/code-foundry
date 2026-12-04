# Terminal: rerun of npm commands, and big pastes

Two terminal fixes from a fuzz pass. They share nothing.

## "Run again" for `npm run …` and `npx …`

A terminal's command line comes from the process table (`kern.procargs2`), not the shell
(`facts.go`'s header: no shell integration). Node's `process.title = "npm run dev"`, which npm
and npx set, copies the title over the start of the argument memory and zero-fills the rest,
while the kernel keeps the original argc. So argv reads `["npm run dev", "", "", ""]`, and
quoting it word for word gave `'npm run dev' '' '' ''`: the tab name, `terminal list`'s RUNNING,
the saved last command and the restored tab's "Run again" all carried a line that is not a
command (`zsh: command not found: npm run dev`).

`commandFromArgv` (`internal/store/terminal/proc.go`) takes that shape as a title only when all
hold: argv has at least two elements and every one after the first is empty (the zero-filled
tail is the evidence); the first has two words or more; its first word has no `/` (a real
`"/My Tools/x" ""` stays one quoted word); it is valid UTF-8 with no control character. The
title's words then go through `quoteArgs` one by one, not raw: the title is text the program
chose, and "Run again" types it into a shell, so `next-server (v15)` becomes
`next-server '(v15)'` and `evil; rm -rf /` becomes `'evil;' rm -rf /`. That also keeps the
4096-byte cut and the "a published line never ends in … unless cut" rule with no new code.

Limits, accepted:

- Arguments that needed quoting come back split: npm joins its arguments with spaces, so
  `--name "a b"` returns as `--name a b`. Only a shell hook could keep them.
- A one-word title (`vite`) keeps the old quoted form; `["vite", ""]` is also what a real
  program with one empty argument looks like.
- A title longer than the original argv memory is cut by libuv with no zero bytes left, the
  parser reads environment strings as arguments, and the shape does not match: the old form.
- npx's title drops some flags (`npx --yes x` reads `npm exec x`); the line still runs.
- Interpreters shown by a resolved path (Homebrew python, Xcode make) are untouched: they run.
- Lines saved before the fix (a `terminal_restore` row, a tab's "ran" line) stay broken until
  that terminal runs another command. No migration.

Checked end to end on a scratch daemon: `terminal new --run "npm run dev"` lists `npm run dev`,
the restore row's foreground is `npm run dev`, and after an interrupt `terminal rerun` runs it
again. `TestGroupCommand` runs a real `node` with a title when node is on PATH.

## A paste over 1 MiB, and write failures nobody saw

The daemon holds at most 1 MiB of input a program has not read (`inputQueue`, `input.go`) and
refuses a Write that would pass it, queuing none of it. The GUI sent a whole paste as one
Write, so a paste over 1 MiB could never land, and the failure went into `AttachState.error`,
which only the "Cannot attach" overlay draws (phase `error`): nothing was shown.

- `TerminalInput` (`gui/frontend/src/terminal/input.ts`) sends a batch in 64 KiB slices, one in
  flight per terminal as before. A slice refused for a full backlog (ResourceExhausted,
  `isInputBacklog`) is sent again after 50 ms until accepted, or until 10 s pass with no slice
  accepted (counted from the last accepted one, so a slow reader that keeps reading never runs
  out). Any other error is not retried: after a transport failure the bytes may have landed.
  The retry is safe only because a refused `push` queues nothing; `input_test.go` pins that.
- The daemon does not block a Write until there is room. `inputQueue` exists so that API callers
  never block on a program that is not reading (`docs/notes/phase1a-terminal.md`); a wait in
  the client fixes the paste without reversing that.
- A failed write now calls `AttachDeps.onWriteFailed`, from the controller still on that
  terminal only, not when it has exited or gone idle, and not for an abort.
  `writeFailureNotice` (`terminal/writeFailure.ts`) turns it into an error toast, "Terminal input
  was not delivered", or nothing when the tab or the app already says it: NotFound and
  FailedPrecondition (the terminal ended), an unreachable daemon (`isUnreachable`, the
  disconnected state), a cancel. Its id is per terminal, so repeats replace it. The sticky,
  invisible `state.error` on a live terminal is gone.

Trade-off, accepted: when the program never reads, the first 1 MiB is delivered and the rest is
dropped after 10 s with the toast, so the paste is cut short and a bracketed paste loses its end
marker (Ctrl+C at the prompt clears it). Before, the whole paste vanished with no word. Keys typed
during the wait queue behind the paste and are dropped with it on a stall.

Gotcha when checking it by hand: the toast has the Toaster's default 4 s, and a `playwright cli
screenshot` under load can take longer than that, so shots taken after a fixed sleep miss it.
Wait for the toast and shoot inside one `run-code` call.
