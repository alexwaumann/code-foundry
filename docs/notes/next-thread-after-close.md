# The next thread after the last one closes

A user found they never used the New thread composer that took a closed thread's place: after an
archive, a snooze or a close they always went to another thread. So when the user closes the last
thread open in a space, the window now opens the next one in its place. The spec is
docs/notes/shell-model.md, "Closing the last thread". This reverses put-away-undo.md's "the window
opens no other thread" for that case; with no thread to open, New thread shows as before.

## How it is built

- **The window picks, the layout places.** The sidebar's order and the Needs you and unread notions
  live in the GUI, so the pick is there: `lib/nextThread.ts` `pickNextThread`, pure, over the
  sidebar's own inputs (`lib/shellSections.ts`). The layout rule is in the daemon: `close_thread`,
  `close_pane` and `snooze_thread` take `next` (`internal/layout/next_thread.go`). When no other
  thread's own tab is open in the space and `next` can open there (lives there, has no tab, is not
  snoozed), its tab takes the closed tab's place: same pane, same index, active when it was, in its
  MRU slot (so the focus stays when it was there), and its remembered set comes back as any open
  brings it back. Otherwise `next` is ignored and the op does what it did.
- **One commit, no composer in between.** A close is one op, so the next thread replaces the tab in
  the same commit. A put-away is not a layout op: the thread store archives, snoozes or removes, and
  the daemon's glue closes the tabs after (ShellsGoing for an archive, the thread's event for a
  snooze or a removal). Running the open after would show the composer for a commit. So the
  commands do the layout part first when given `--next`
  (`internal/command/commands_thread_next.go`, a `ThreadBackend` wrapper):
  - archive and remove apply `close_thread` with `next_only` (close only when next takes the place,
    else change nothing), then call the thread store; the glue's `archive_thread` then finds the tab
    gone, or puts the composer in as before;
  - a snooze applies `snooze_thread` with `next` (it records where the tab was, without a composer),
    then calls the store; the glue skips a thread the layout already knows is snoozed, as it always
    did. A snooze the store then refuses wakes the thread in the layout again (`set_snoozed`): its
    tab goes back beside the next thread.
- **Every GUI path, one place.** `stores/commands.ts` gained `amendCommands`: like `watchCommands`,
  it hears every command the window runs for its user (no `caller`), before it runs, and can add
  args. `stores/nextThread.ts` adds `next` to `tab.close`, `thread.close`, `pane.close`,
  `thread.archive` (archiving), `thread.snooze` (not `clear`) and `thread.remove` when the closing
  threads include one whose tab is open in the current space and no other thread's is. Keys, menus,
  tab buttons, the palette, bulk actions and drops all reach it; no call site changed. The amender
  runs before the watchers, so the Undo toast sees `next`.
- **The mock** mirrors it: `close_thread` (its simplified one) and `close_pane` (ported, pinned to
  the shared cases) take `next`; its `thread.archive`, `thread.snooze` and `thread.remove` do the
  layout part first, and its glue skips a thread already snoozed.

## Decisions on the open points

- **Only this window's user's own action** opens a next thread. A close from the CLI, another
  window, a plugin or a page (a `caller`), or a thread putting itself away sends no `next`, so it
  behaves as before. The daemon never picks by itself.
- **Needs you's order: the oldest ask first.** The section draws the most recent ask first; the
  brief asked for the oldest first over the same set and scope, so the thread that has waited
  longest gets the user. An ask with no known time sorts last.
- **Another space's Needs you thread is skipped**, even with the section showing every space: a
  close does not switch spaces. Every rule reads only the closing space's threads.
- **Unread finished threads** are the sidebar's "done" group, pinned ones included (they sit with
  the pinned rows but are still unread), newest first.
- **The row below** is read from the Active list as drawn, all of it, whatever the sidebar has
  collapsed. A Working thread is not in Active and is not a candidate. A closed thread not in the
  sidebar (a child) has no row: the first Active row is taken.
- **Bulk.** Every thread put away counts as gone for the pick. The daemon puts the thread whose tab
  has the focus away last (`focusedLast`), so its place is the one taken, with the focus; the
  others' panes get New thread as a put-away always gave them. The window reads the same thread's
  row (its anchor), else the last open one in the order given.
- **close_pane with next** keeps the pane: its tabs all close (recorded for cmd+shift+t as before)
  and the next thread is its one tab. "Closing its pane" was in the brief, and keeping the pane is
  what the rule asks for.
- **Focus return when another thread is open** is unchanged: the most recently focused tab, which
  may be a page (a pull request) rather than the other thread. The rule only adds the case with no
  thread left.
- **Undo.** The put-away thread goes back to its place and takes the focus it had: `thread.open
  --pane --index [--focus]` straight after the unarchive or unsnooze, without waiting for the
  wake. Under Tabs the next thread stays open beside it; under Panes and Single the open replaces
  it, as any open does. A snooze's own wake (its time comes) puts the tab back beside the next
  thread under Tabs; under Panes and Single conform keeps the pane's active thread and the woken
  one stays closed (case `set_snoozed-wake-beside-the-next-thread-panes`), as a wake never takes
  the focus.

## Gotchas

- `layoutResult` gives the app no message (the layout shows the change); the command tests read
  "opened in its place" from a CLI call.
- `threadA` is taken in `internal/command`'s tests; the new ones name their threads `closedA`, `nextB`.
- The JSON cases' tab kind "settings" is not a layout kind; a pull request tab needs `slug` and
  `number` params.
- A thread with `snoozed` in a case needs its `space` too, or Decode repairs it and the case is not
  in normal form.

## Tests

- Go: cases `close_thread-next-*`, `close_pane-next*`, `snooze_thread-next*`,
  `set_snoozed-wake-beside-the-next-thread*` (Tabs, Panes, Single); `TestCloseVerbsOpenTheNextThread`,
  `TestPutAwaysOpenTheNextThread`, `TestFailedSnoozeGivesTheTabBack`, `TestBulkPutAwayFocusedLast`
  (internal/command); `TestLayoutGlueAfterANextThread` (the glue after the layout part).
- vitest: `lib/nextThread.test.ts` (the pick), `stores/nextThread.test.ts` (which command carries
  which `next`, a caller's none), `stores/putAwayUndo.test.ts` (Undo with a next thread),
  `mock/layout.test.ts`.
- e2e `next-thread.spec.ts`: cmd+w on the last thread (Tabs) and an archive (Panes) show the next
  thread in the same pane with the focus.
