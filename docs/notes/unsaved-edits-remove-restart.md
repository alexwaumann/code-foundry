# Unsaved File-tab edits: remove and restart ask first

A fuzz pass found three user actions that ended a File tab's unsaved edits without the Save,
Discard, Keep editing question that archive, cmd+W and a pane's close already ask, and an update
dialog that grew off screen. Window-only; no daemon, proto, command or setting change.

## What asks now

`stores/fileEditGuards.ts` registers command guards (`stores/commandGuards.ts`) for
`thread.archive` (as before), `thread.remove`, `space.remove`, `app.restart` and `app.relaunch`.
The registry covers every path that goes through `runCommandForResult`: buttons, menus, bulk
actions, the palette (Remove Space keeps the daemon's plain confirmation, `palette-live-args-and-gates.md`),
a key bound with args, and Settings' Restart for dictation. Two callers skip the registry
(`invokeConfirmed` / `invokeCommand`) and call the guards themselves:

- `shell/spaceActions.ts removeSpace` (the Remove space dialog) asks `guardRemoveSpace` for both
  choices, Move and Archive.
- `stores/update.ts runUpdateAction` asks `guardRestart` before Restart now / Install and restart
  now and before Relaunch. Keep editing (or a save that failed) closes the update dialog, so the
  file is in front instead of behind a modal, and nothing restarts.

With nothing dirty every guard answers `true` synchronously, so those commands run exactly as
before, in the same tick.

## Which files a space's removal ends

`internal/layout RemoveSpace` puts a thread's linked tabs away with it and closes every other tab
(`Result.Closed`): unlinked tabs, and linked ones with "Closes with thread" off (`stays`,
`owners.go closesWith`). So `guardRemoveSpace(space, archive)` asks about:

1. with `archive`, the dirty files of the space's live threads, open or put away (the old
   sentence: "Removing this space archives its threads, which closes this file for good.");
2. then, for either choice, the dirty sessions of the File tabs it closes ("Removing this space
   closes this file."), less those already asked and those whose File tab is also open in
   another space (that tab keeps the session in view).

An unlinked closed tab's draft is not destroyed at once (`prune` keeps a dirty tab-less
session, and reopening the file finds it), but nothing says it is there and quit loses it, so it
is asked about. The last space and an unknown one answer `true`: the daemon refuses them, so
nothing should be discarded first. The palette's `space` arg is resolved as the daemon's
`resolveSpace` does (id, name any case, unique suffix of four or more); an unresolved one
answers `true`.

## Order, and what is left out

- The guard runs before the daemon's own confirmation ("Remove thread …?", "Remove space …?").
  Discard then Cancel leaves the thread or space with the edits discarded. Accepted, as for a
  tab's own close question; moving it after the confirmation needs a new stage in
  `invokeConfirmed`.
- A dirty File tab linked to a hidden child thread that a remove or archive cascades to is not
  asked about (the same gap as archive's). Not in the triage.
- Quit (cmd+Q, closing the window) still loses edits: it needs the Wails host.
- `daemon.restart` has no guard: only the daemon exits, the window and its sessions stay (only
  error fallbacks reload the page). Checked on the mock drive: a dirty tab stays "Unsaved"
  across it. The dev drive cannot show it (`scripts/drive.sh` exits with its daemon).
- `shell/layoutService.ts restartOldDaemon` has no guard: its notice shows only while the
  layout service is missing, when no File tab can exist.

## The update dialog's thread list

`BusyThreads` puts the rows in `update-busy-list`, at most `max-h-40` (about eight rows), then it
scrolls; the heading keeps the full count. The dialog is a flex column no taller than the window
below its 14vh top (`max-h-[calc(86vh-16px)]`), and the list is its only item that may shrink
(`min-h-0`), so at the window's minimum (940 by 500) the buttons stay in view. Not re-centred: the
position change was not needed. `e2e/update.spec.ts` checks the geometry at 1280×800 and 940×500.

The confirm question opens over the update dialog and over the Remove space dialog (its portal
is mounted later, same z-index); Escape answers it first (Keep editing).
