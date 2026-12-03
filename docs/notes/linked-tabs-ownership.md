# A child thread's tabs close and come back with its lead

A user reported it: a child thread (one another thread created) opened a pull request tab. The
row under the tab's strip names the lead ("Pull request of ● lead": display only,
`linked-names-lead.md`). The user closed the lead and the tab stayed open. `tab.thread` is the
child, and the layout's put-away (`internal/layout/thread.go putAway`) took only tabs whose
`Thread` was the closed thread.

## The rule

A linked tab's **owners** are its own thread and every thread up that thread's creator chain:
the chain `leadOf` / `sidebarAnchor` walk in the GUI and `thread.open --from` walks in the command
layer. The stored link stays the child: `tab.thread` is never rewritten.

When thread tabs leave a space, a linked tab there closes with them when, after the step, no
owner of it has its own tab open in that space. While any owner is still open there, it stays.
It joins the remembered set of the nearest of its owners that closed, and comes back when that
thread opens again (the lead reopening restores its children's tabs, into their old panes by the
existing restore rules). Terminals closed this way keep running.

A thread whose creator was removed is its own lead (the sidebar's rule); an archived creator
still counts. A creator cycle ends the walk where it repeats.

## How it is built

- **The chain reaches the pure layout package as an option.** `layout.Options.Creators`
  (thread → its creator, only for creators that still exist). The layout store reads it at every
  op through `Options.Creators func() map[string]string`, as it reads the settings; the daemon
  (`internal/daemon/layout_creators.go`) builds the map once per thread-store snapshot (snapshots
  are immutable, so a pointer compare says when to rebuild) and shares it read-only. The layout
  store imports nothing new: the daemon passes a func. An op argument (as `Parent` is for
  `open_thread`) was the other way: every put-away path (close, close pane, archive, snooze,
  replace, preview, move, remove space, conform) and every caller (GUI, CLI, the daemon's glue)
  would have had to resolve and pass the chain, and a missed one would silently fall back to the
  old rule.
- **`owners.go`**: `owners(thread)` walks the map (nearest first, stops at a repeat), and
  `closesWith(sp, tab, going)` decides one tab. `going` is who leaves in one step: the threads
  whose tabs close (`closing`) and a thread whose tab takes the place of one of them
  (`opening`, under Panes and Single and for a replaced preview), which counts as open: the child
  replacing its lead keeps its own tabs.
- **`putAway`** takes the tabs whose `closesWith` is the thread being put away. Its callers pass
  who else leaves: `close_pane` passes every thread of the pane, so a pane holding a lead and its
  child puts the child's diff into the child's set (the nearest owner that closed) and does not
  leave it behind because the other thread's tab was still in the tree mid-op.
- **`restore`** places a descendant's tab that cannot go back in its old pane from the pane of
  the thread restoring it (`placeBy` with that thread as the anchor) when its own thread's tab is
  not open, so it lands beside the lead rather than in whatever pane has the focus.
- **`dropRemembered`** (a surface opened again by itself) also drops the record from any set
  holding it for that thread, so a lead's next open brings no second copy.
- **`move_thread`** takes the tabs that would close with the thread in the old space, so a lead
  moved to another space takes its children's tabs with it (the earlier note left this for the
  lead to decide; the brief lists moving among the put-away paths).
- **The mock** (`mock/layout.ts`) ports `closesWith` for its `close_thread`, the Panes replace
  and its snooze and archive glue (`putAwayThread`), with `Options.creators` filled from the
  mock threads' `createdBy`. It still remembers nothing.

## Decisions

- **The child's own close follows the same rule.** Closing a child while its lead's tab is open
  leaves the child's diff (the lead owns it too). This is the agreed rule applied as written;
  before, the child's tabs always closed with the child.
- **Archiving the lead does not end its descendants' tabs.** The archive rule for its own tabs is
  unchanged (closed everywhere, terminals ended). A descendant's tab that would close with it goes
  into the remembered set of the thread that opened it (`Result.Kept`, terminals running), and
  the records of descendants' tabs the lead's own set held (from an earlier close) move there too
  instead of being ended. The descendants are not archived, and a terminal belongs to the thread
  that started it; their tabs come back when they are opened. "Archive them all" (the cascade for
  children) archives each child as well, and each child's archive ends what its set holds. The
  set chosen is the tab's own thread's, not the next owner up: the lead's set is gone, and the
  tab's own thread is the one a user reopens to see it.
- **Archive looks in every space**, as it does for the thread's own tabs.
- **No migration.** Nothing stored changes shape: remembered sets already held whole tabs, with
  their own `thread`.

## Tests

- Go op cases (`internal/layout/testdata/ops/*owner*.json`): the lead closes with a child's tab
  open; the child's own tab open keeps it; the lead open keeps it when the child closes; a
  grandchild's terminal (and kept while the middle thread is open); the lead reopening restores
  into the old pane, and places fresh from its pane when that pane is gone; Panes replacing the
  lead with another thread and with the child; Single; a pane holding lead and child; a removed
  creator; a cycle; archive; move; snooze. `owners_test.go` for the walk;
  `internal/store/layout/creators_test.go` that the store reads the option at every op;
  `internal/daemon/layout_creators_test.go` for the map (removed creator, cycle, one build per
  snapshot).
- vitest `mock/layoutOwners.test.ts` for the mock's port. The mock does not run the new op cases
  (they remember sets: `notPorted`).

## Rebased onto next thread after close

`next-thread-after-close.md` (#946) landed first: when the user's close, snooze or pane close takes
away the last thread open in a space, the window names a Next thread whose tab takes the closed
tab's place. Its put-away calls now pass `going` too:

- **Next counts as open (`going.opening`)**, exactly as the thread taking the place under Panes
  does. `closeForNext` passes the closed thread as `closing` and Next as `opening`; `close_pane`
  passes every thread of the pane as `closing` and Next as `opening` when Next fits; `snooze_thread`
  decides `nextFits` before its put-away and passes Next as `opening` when it does. So a linked tab
  Next owns stays: the closed child's diff when its lead is Next, a grandchild's terminal when an
  ancestor is Next. The window's pick never names a child thread, but the op takes any Next, and a
  closed lead's child named as Next keeps its own diff the same way. Without a fitting Next nothing
  changes.
- **`nextFits` is unchanged.** It counts only threads' own tabs ("no other thread's tab is open in
  the space"), and the put-away moves only linked tabs, so ownership changes neither its question
  nor its answer; when it holds, Next is the only owner that can keep a linked tab.
- **The mock** follows: its `close_thread` and `close_pane` given `next` and `putAwayThread` (the
  snooze glue, which now also takes `Options`) pass Next as `opening` to `closesWith`.

Tests: Go op cases `close_thread-next-owner-child-keeps`, `close_thread-next-owner-lead-keeps`,
`close_pane-next-owner-keeps` (also run against the mock: it remembers nothing),
`snooze_thread-next-owner-keeps`; vitest in `mock/layoutOwners.test.ts`.

## End to end

On a scratch dev daemon (`make drive DAEMON=dev`, Panes, the default of a new home): a lead and a
child made with `thread new --no-project --created-by`, the child's terminal opened as the child
(`CODE_FOUNDRY_THREAD=<child> terminal new`) beside the lead. `thread close <lead>`: "1 linked tab
remembered", the terminal listed in the lead's set and still running; `thread open <lead>`: it
came back in its old pane. Opening the child in place of the lead kept the terminal; the lead in
place of the child kept it; a third thread in place of the lead put it away with the lead, and
the lead's next open brought it back. `thread archive <lead>` from the CLI archives its children
too (the cascade), so the child's terminal ended with the child, as decided above; the
lead-only archive is covered by the op case.

## Agents' guide

`code-foundry guide layout`'s line on `thread close` now says the tabs of threads it created come
back with it too (the layout topic is outside the index's byte budget).
