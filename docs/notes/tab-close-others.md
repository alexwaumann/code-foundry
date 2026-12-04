# Close and Close others in every tab's menu

A fuzz pass found that only thread and terminal tabs had Close in their context menu, most tabs
(File, Diff, Pull Request, the pages, a composer) had no menu at all, and nothing closed a pane's
other tabs: a user with 30 to 49 tabs in a pane closed them one at a time.

## What it is

- `tab.close-others` (internal/command commands_tab_close_others.go): keeps one tab (default the
  focused one; from inside a thread it must be named) and closes the rest of its pane. In the
  palette, bindable, no default chord, no `When` (a right-clicked tab in a pane without the focus
  must work). From a thread: not recorded, the user's focus kept. Left out of the guide's index
  (`NoIndex`): listing it put the guide 35 bytes over its budget, and it is the user's tidying.
- One layout op, `close_other_tabs` (internal/layout close_others.go), not a loop of
  `close_tab`/`close_thread`:
  - The reopen history keeps 20 entries per space (`MaxClosed`). A loop records one entry per
    tab, so most of 30 tabs could not come back and every older entry was pushed out. The op
    records one entry; one cmd+shift+t brings every tab back, in its old order around the tab
    that stayed (`Closed.Index` is that tab's place among them), the old active tab focused.
    One other tab records close_tab's entry shape.
  - A loop closing a thread tab with `close_thread` puts away every tab linked to that thread,
    including the tab asked to stay when it is that thread's diff or file in the same pane. The
    op passes the kept tab as `going.keep`, which `closesWith` never puts away.
  - One commit: no focus hopping, no half-done state when a step is refused.
  The cost: one proto message (`CloseOtherTabsOp`), the mock's op, and a reopen path for a
  several-tab entry that is not a whole pane (`reopenTabs`: each tab as `reopenTab` puts one
  back, at its place; the pane gone, each is placed as it would open now).
- Focus: the tab kept becomes its pane's active tab and takes the focus only when the focus was
  in its pane. A focus elsewhere stays, unless it was on a linked tab put away (as close_thread).
- Terminals: closing a terminal's tab ends its shell, so the verb asks once when the tabs it
  closes include terminals ("Close 6 other tabs? 2 terminals end.", button Close). A terminal
  linked to a thread whose tab closes with them is put away and keeps running, so it does not
  count. The count does not follow ownership up a creator chain (the store knows the creators,
  the command does not): a child's terminal whose lead's tab is among them counts as ending
  (asks when it need not), and a linked terminal whose thread closes but whose lead stays open
  elsewhere in the space ends without counting. Both are rare; a dry run of the op in the
  command would fix them and was not worth a store API.
- A single `tab.close` on a terminal stays unconfirmed, as before.

## The menu

- `TabContextMenu` (components/shell/PaneTabStrip.tsx) always renders a menu now: the surface's
  own items, a linked tab's "Closes with thread", a separator, Close (⌘W, the chord the thread's
  Close shows, hardcoded as there) and Close others (disabled when the tab is alone in its pane).
  The strip, the collapsed rail and the pane header under Panes/Single all wrap in it.
- Thread and terminal tabs keep their own Close (`ShellSurface.tabMenuHasClose`): the thread's
  after Archive with Fork and Remove last (docs/notes/thread-tab-menu.md), the terminal's
  "Close terminal", which says the shell ends. Their `tabMenu` gets the Close others item and
  places it right after that Close, so Close is never shown twice. The header's "…" is unchanged.
- Both items act on the tab right-clicked, not the active one. They run as cmd+w does: each
  other tab's surface is asked first in strip order (`mayClose`: a File tab with unsaved edits
  offers Save, Discard, Keep editing; Keep editing closes nothing; the kept tab is never asked),
  then the keyboard follows into the focused pane (shell/tabMenuClose.ts). The menu does not
  hand the focus back to its trigger, which may be gone.
- Tabs that had no menu now have one, so the webview's own menu no longer shows on them,
  including the space's empty "New thread" tab.

## Gotchas

- Discard on a file's question and then Cancel on the terminals' confirmation: the discard
  stands (the same order as closing a pane).
- From a thread or the CLI no unsaved-edit question is asked: a dirty edit session outlives its
  tab (stores/fileEdit.ts `prune`).
- Every tab having a menu made the pane header's tree the same shape for every kind, so a
  pane whose active tab went from a thread to a composer reused `HeaderTitle`, whose title
  and provisional hooks are each surface's own: React's hook-order error took the app down.
  Before, a composer's bare row remounted the header and hid it. `ThreadPaneHeader` now keys
  its row by the tab's kind; a thread to thread change still reuses the row.
- The op is left out of property_test.go's generator so the chosen seeds keep their sequences.
- The mock ports the op without remembered sets and keeps its reopen history in its verbs, with
  each tab's old index (`at`).

Left out (triage): arrow keys between tabs, an overflow list, Close to the right, Close all.
