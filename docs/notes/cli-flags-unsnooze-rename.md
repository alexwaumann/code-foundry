# One flag for a yes/no, one verb that ends a snooze, the thing first

Breaking changes before 1.0 (docs/ARCHITECTURE.md §15).

- **A stated yes/no is a value.** `thread info --open=false` was read as "not --open", so it toggled:
  a script that said "hide it" twice showed it again. The same for `pane collapse --on=false`,
  `pane fullscreen --on=false` and `terminal quick --open=false`. Now `--open` (or `--on`) says one of
  two states, and only leaving it out toggles. `--close` and `--off` are gone; contractlint's
  `flag-pair` refuses such a pair. `pr auto-merge --off` stays: it has no `--on` beside it.
- `terminal quick --height` alone still keeps the terminal open or closed (the height drag).
- **`thread unsnooze` ends what is left of a snooze**, whichever it is: a snoozed or saved thread
  comes back to the list, a woken one ("snooze ended") goes idle at its prompt. `thread snooze --clear`
  did the first and `thread snooze clear` the second. It clears the mark first and unsnoozes only
  when there was none, since a thread with the mark is no longer snoozed. The daemon's RPCs are as
  they were: `SnoozeThread` with nothing set, and `ClearSnoozeEnded`.
- It does not refuse a thread that is not snoozed. The undo toast may run it before a snooze that a
  thread asked for itself has been carried out at the end of its turn.
- **In the app** the palette has "Snooze Thread" and "Unsnooze Thread" instead of "Snooze or Unsnooze
  Thread" and "Clear Snooze Ended", and lists the second only for a thread that has something to
  end. The menu bar's Snooze… still ends the snooze of a snoozed thread. The undo toast's previous
  reminder of a thread that had none is `null`, which runs `thread.unsnooze`.
- **`workspace`, `space` and `tab rename` begin with the thing**, as `project rename` did
  (`thing-first`). `thread rename` keeps `--id`: a thread's verbs take theirs as a flag, because it is mostly
  the caller's own. The name of a space or tab is the last argument and takes every word after it.
- `terminal quick --id` named a thread, and every other terminal verb's `--id` is a terminal: `--thread`.
- The guide is at its size limits (`internal/skills/budget_test.go`), so the help of `thread snooze`
  lost its example and the guide a half sentence.
