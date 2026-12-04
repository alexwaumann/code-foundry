# An Undo toast after a put-away, and the pane a put-away keeps

A user wants putting a thread away to feel safe and take one gesture. Since a snooze no longer
tears a thread down or asks first (snooze-without-teardown.md), the safety net is an Undo. And
putting away the thread a pane showed should not rearrange the window: the pane stays.

## The Undo toast (stores/putAwayUndo.ts)

* **When.** After this window's user snoozes (a time, the default chord, Save for later) or
  archives one thread or several, by any GUI path. It hears of them through a watcher on the command
  runner (`watchCommands` in stores/commands.ts): `runCommandForResult` calls each watcher before
  the command runs, without a `caller`, so plugins and pages never count; a watcher returns what to
  do on success. Every GUI path (row buttons, row/header/tab menus, the bulk menu, chords, the
  palette, drops on the Snoozed and Archived headers) goes through it, so no call site changed.
  The CLI, another window, a thread's own put-away and auto rules never reach this window's runner:
  no toast. A failure or a declined confirmation calls nothing.
* **What.** `putAwayOf(name, args, ctx)`: `thread.snooze` with `until` or `save` (not `clear`);
  `thread.archive` with `archived` true, or without it (the toggle: archive one thread unless it is
  archived now; several always archive). `descendants-of` is left out (nothing a GUI path sends).
* **Its success toast is replaced.** The watcher's answer returns true and the generic success
  toast is skipped (toast-success-rule.md: rule 3, a next step).
* **The card.** Through `lib/notify` and sonner, no new component. `notify` gained, for every
  toast: `level: "neutral"` (the plain card, sonner's level-less `toast`), `icon`, `position:
  "bottom-left"`, `onClose` (sonner's onDismiss and onAutoClose) and `NoticeButton.chord`, drawn
  after the label quieter (`ml-1.5 font-normal opacity-70`, as FileEditBar draws one), in action,
  cancel and `buttons` rows alike. Icons: AlarmClock (snooze), Bookmark (save), Archive.
* **Position.** One Toaster: sonner draws a list per position, each with the Toaster's offset, so
  `offset={{ bottom: 20, right: 20, left: 20 }}` gives the bottom-left list the same 20px margins.
  No second Toaster. Sidebar open or a rail, it sits at the window's corner, over the sidebar's
  foot. No zoom compensation: like the bottom-right toasts, the offsets are CSS pixels.
* **Words.** Title "Snoozed until tomorrow, 9:00 AM" (`snoozeUntilPhrase`: "tomorrow, …",
  otherwise `snoozeTimeShort`: "3:12 PM", "Thu 9:00 AM", "Oct 19, 9:00 AM"), "Saved for later",
  "Archived"; several: "Snoozed 3 threads until …", "Saved 3 threads for later", "Archived 3
  threads". A snooze whose time the window cannot parse says "Snoozed". Description: the name
  (a thread without a name: its id, as the rows show it), "a and b", or "a, b and N more", in a
  `truncate` span. Names are read before the command runs.
* **Timer and close.** 5 s, `closable` (the X always shows). Sonner pauses the timer while the
  pointer is over a toast list (its `expanded`). Replacing a toast with the same id restarts its
  timer.
* **One at a time.** Every undo toast has the id `put-away-undo`; a newer one replaces the one
  showing and becomes what Undo undoes. The module keeps the put-away showing; the old toast's
  onClose does not clear the newer (it checks identity).

## Undo

* `thread.snooze --clear` / `thread.archive --archived false`, `id` for one, `ids` for several,
  quiet (the rows show it), in the first thread's context. Neither shows an undo toast.
* **Focus.** Before the command runs, the watcher records whether one of the threads' tab was the
  current space's focused tab. When the window's next thread took the put-away thread's place
  (the command carried `next`), Undo opens the thread again in that pane at its old place
  (`thread.open --pane --index`, with `--focus` when it had it) instead of waiting for the wake:
  under Tabs it goes beside the next thread, under Panes and Single in place of it. After a snooze's undo it waits (2 s at most) for the daemon to put
  the tab back, then `tab.focus` (the wake never takes the focus, snooze-without-teardown.md);
  after 2 s, `thread.open --focus`.
* **Archive.** An archive forgets the layout's state of the thread, so the window records where each
  thread's tab was (pane, index). After the unarchive it opens the tab there: in place of the empty
  composer now at that place (`open_thread` with `compose`, which the composer send already uses),
  else `thread.open --pane --index` (quiet; refused when the pane moved space), else plain
  `thread.open`. A thread with no tab open stays closed, as an unarchive leaves it. Its process and
  terminals the archive ended do not come back (accepted).
* **What the archive took with it** (a fuzz pass found Undo left these behind). Before the command
  runs, the watcher also records which of the threads were pinned, and their workers: every thread
  below one of them in the `createdBy` tree (`createdUnder`, the daemon's cascade rule) that is live
  then and not itself picked. Undo unarchives the picked threads and those workers still archived
  in one `thread.archive --archived false --ids` (a worker archived before, or unarchived meanwhile,
  or whose archive failed, is left as it is), then `thread.pin --pinned true` for each pinned one
  (after the unarchive, so it only pins), then puts each picked thread's unsent draft back, before
  its tab opens. The toast's description names the workers: "Alpha Lead and its 2 worker threads",
  "a and b and 1 worker thread"; the title still counts what the user picked. Workers' tabs are not
  reopened. All of it is in the window: no proto or daemon change.
* **The draft is parked, not cleared** (`shell/composerDrafts.ts`). On a thread's change into
  archived the prune takes its non-empty draft out with its attachments' object URLs alive
  (`takeDraft`) into a memory map; `restoreArchivedDraft(id)` (Undo only) puts it back unless
  something was typed into the thread since, then the parked one is revoked. Once per archive, the
  last 20 at most (oldest revoked), emptied on start, revoked when the thread leaves the list. Any
  other unarchive (a menu, the CLI) still brings no text back: archiving drops unsent text, as
  `fuzz-2026-11-15-drafts.md` says. The archive's event reaches the window before the toast can be
  clicked (the toast shows on the command's answer, which follows the commit); checked against a
  dev daemon. Should the event come after Undo, the restore finds nothing and the text is lost, as
  before.
* **Accepted limits.** A worker started below the thread while the archive ran (the daemon's
  second cascade pass) is not in the window's record and stays archived after Undo. A window
  reload within the toast's five seconds loses the parked draft (memory only).

## Keys (keys/bindings.ts, "Key precedence" item 0)

While an undo toast shows, cmd+z runs its Undo and Escape closes it, before view actions and a
focused prompt or pane, so a put-away is undone from the composer it leaves behind. Narrowed in
`keys-dialogs.md` (`undoTakes`), where a fuzz pass found the toast taking both keys from everything
for 5 s:

- Neither key goes to the toast under a dialog or the palette.
- cmd+z stays the toast's from the untouched composer, but once the user has typed in any field
  since the toast showed (a window `input` event), it is the field's (or the terminal's, the code
  editor's) again, until a newer toast.
- Escape goes to the toast only where nothing else owns it: not with a menu, popover or select
  open, an inline rename in progress, from a text field, a prompt with its card open, a docked
  ask, a terminal or the code editor.

A keybinding recorder (settings) still captures first: it records chords literally. With no undo
toast both keys do what they did. The native Edit menu's Undo item has cmd+z too; the page's preventDefault keeps
it from running, as for the other cmd chords the window handles.

## The pane a put-away keeps (internal/layout/keep_pane.go)

* `snooze_thread` and `archive_thread` close the thread's linked tabs first; then, when its own tab
  is its pane's only tab, `composerInPlace` puts the space's empty composer in its place: in front,
  in its MRU slot (so a focused pane keeps the focus, on New thread), the pane kept. A pane with
  other tabs shows its next one, as a close does. No other thread opens, unless the window's user
  put away the last thread open in the space: the window's next thread then takes the place
  instead of the composer (docs/notes/next-thread-after-close.md, which supersedes this for that
  case).
* A space has at most one empty composer. One open in another pane among other tabs moves here
  (as a pane's "+" moves it). One that is alone in its pane stays there and the thread's pane closes
  as before: the space already shows New thread, and moving it would close that pane instead.
* `SnoozedTab.Composer` records the composer's tab id. The wake (`snoozedBack`) puts the thread's
  tab in place of that tab while it is still an empty composer (`threadInPlace`); once typed in
  (a draft, same tab id) the thread's tab goes back at its old index, beside it. `Beside` is still
  recorded, for a pane the user closed meanwhile.
* A user's close (close_thread, close_tab, close_pane) still closes the pane: only put-aways keep it.
  Since next-thread-after-close.md a close given a next thread keeps it too, with that thread.
* It is the layout's rule, so it holds for the CLI and other windows. `archiveCleanup` no longer
  selects HOME once the layout has loaded: that opened a composer beside the thread's tab before the
  layout closed it. Before the layout loads, it still does.
* Under the "threads open as" Panes and Single modes (#830) a thread pane may hold a composer, so
  the rule applies unchanged.
* The mock mirrors it: `putAwayThread` (snooze in its space, archive everywhere, the composer in
  place) and `threadChanged`'s wake into the untouched composer. The mock's glue now also closes an
  archived thread's tabs (it did not before), as the daemon's ShellsGoing does.

## Choices where the brief was silent

* A put-away that empties a pane's strip only together with its linked tabs (thread + its diff in
  one pane) keeps the pane too: what counts is the thread's tab being alone once its set is out.
* A New thread tab that takes the place is the home composer (no project), or the space's existing
  empty composer with its params.
* A bulk put-away where several threads had tabs: only the focused one gets the focus back.
* `thread.snooze.default` reached without its presenter (no such thread in the window's list)
  shows no undo toast; with the presenter it runs `thread.snooze` and does.

## Tests

* Go: JSON cases `archive_thread-only-tab`, `snooze_thread-only-tab` (updated),
  `snooze_thread-open` (updated), `snooze_thread-only-tab-moves-the-composer`,
  `-composer-alone`, `set_snoozed-wake-replaces-the-composer`, `-beside-a-draft`;
  daemon `TestLayoutGlueSnoozeAndUndo` (the kept pane, then the same tabs back),
  `TestLayoutGlueArchiveKeepsThePane`.
* vitest: `stores/putAwayUndo.test.ts` (putAwayOf table, words, every path's toast and no
  success toast, no toast for a failure, a declined confirm, unsnooze, unarchive, a plugin;
  the fixed id; Undo's commands and ids; focus back; archive reopen in the composer's place or
  beside a draft; cmd+z and Escape with and without a toast, from a focused prompt),
  `components/ui/undoToast.test.tsx` (the real card: bottom-left list and its 20px, chord inside
  Undo, close button, hover pause), `mock/layout.test.ts`.
* e2e `put-away-undo.spec.ts`: the corner and margins (open, rail), cmd+z from the composer a
  snooze left, the archive's kept pane and cmd+z being the field's again; SHOTS make the PR's.

## Daemon restart

Yes: a layout rule and a field (`snoozed_tab.composer`); no migration.
