# "Closes with thread": one switch per linked tab

Stacked on `linked-tabs-ownership.md`, which made a linked tab close and come back with every
owner up its thread's creator chain. A user wants some of those tabs to stay: a pull request
they opened themselves from the Pull Requests page that happens to be linked to a thread, or a
terminal they keep using after the thread is done. The agreed design is sketch round 1 section 2
option A ("words and a switch") and round 2 section 2 (the row with long names).

## The rule

- Every linked tab has a flag. **On** (the default): it closes and comes back with its owners, by
  the ownership rule. **Off**: it stays where it is when they close. It is still linked: the row
  names the thread and takes you there, smart swap and the rest are unchanged; it is only never
  put away.
- **Starting value**: on when the tab opens while one of its owners has its tab open in that space,
  whoever opened it. Off when the user opens it while no owner is open there. A thread's own call
  for a surface while its tab is not open keeps today's placement (that area is on hold) and starts
  on.
- A tab switched off and later closed by the user is just closed (it is in the reopen history as
  any tab). A thread reopening restores only what was put away with it.

## How it is built

- **The flag** is `layout.Tab.Stays` (`stays` in the stored JSON, `LayoutTab.stays = 9` in the
  proto): its zero value is "on", so every layout stored before it loads with the switch on. No
  migration.
- **The rule's one check** is in `owners.go closesWith`: a tab that stays never closes with
  anyone. Every put-away path goes through it (close, close pane, Panes and Single replace,
  preview replace, snooze, remove space), and so does `move_thread`, so a tab that stays is also
  left behind when its thread moves to another space ("stays where it is").
- **Archive** leaves it open too (`archive_thread` skips a tab that stays). The user kept it; the
  archive's own rule (close the thread's linked tabs, end its terminals) is for tabs that follow
  the thread. A terminal of the archived thread still ends with the thread's other shells (the
  thread store removes them), and its tab goes then; a pull request, diff or file tab stays.
- **The op** `set_closes_with_thread {tab, on}` (`closes_with.go`) sets it, refusing a thread's own
  tab and an unlinked one. **The command** `tab.closes-with-thread [<tab>] [--on]` (toggles
  without `--on`) is the one user action; the row and the menu run it. It is NoPalette,
  NoKeybinding and NoIndex like `tab.keep`: it acts on one tab, from that tab's own controls, and
  the agents' guide index has a byte budget.
- **The starting value** is `OpenSurface.User`: the command layer says who asked
  (`uctx.FromUser()`) on every verb that opens a linked tab (the item verbs, `view.thread-diff`,
  `terminal.new`, `ui.focus.terminal`); `LayoutService` is the windows' service, so an open from a
  window is the user's. The layout decides "an owner is open in the space" with the same creator
  chain (`ownerOpen`). A tab already open keeps its own value (rule 1 focuses it).
- **The mock** has the flag, the op (so the GUI runs the shared op cases for it), the starting
  value (an open is the user's unless it keeps the focus, as the daemon's verbs decide) and the
  verb.

## The row

`components/shell/LinkedRow.tsx`: "Pull request of ● thread · in Space", then the surface's end
slot, then "Closes with thread" and shadcn's `Switch` (default size) at the right end. The words are the
switch's `<label>`, so a press on them flips it too. The tab's context menu ends with a checkbox
item, "Closes with thread", checked while on (`ClosesWithThreadItem`, shadcn's
`ContextMenuCheckboxItem`, added to `components/ui/context-menu.tsx`); a linked tab whose surface
has no menu of its own (a diff, a pull request, a file) now has a menu with just that item.

**Giving way as the pane narrows** (`shell/linkedRowFit.ts`, pure): the room left after what never
drops (padding, gaps, the kind, the dot, "· in <space>", Reset, the switch) goes to the name and
the words. The name is cut first, down to `NAME_MIN_PX` (64, or its whole width when shorter); then
the words drop; then the name is cut further. The widths are measured, not guessed: an invisible,
inert copy of the row at its natural width (`w-max`, the name uncut, the words shown) gives the
name's and the words' widths and the total; the end slot is measured on the row itself. A
`ResizeObserver` on the row, the copy and the end slot re-measures. When the words drop the switch
gets a tooltip with its name (an icon-only control's name: nothing else on screen names it then);
while the words show it has none (it would repeat them). The name keeps its `Tip whenTruncated`.

**The terminal's folder hint is gone from the row.** A user does not want the path there. The Reset
control stays while the terminal has left the thread's directory, and the folder moves into its
tooltip ("Start a fresh shell in the thread's folder, ~/src/app"): hidden information, so a tooltip
is right. The quick terminal's header keeps its hint as it was.

## Decisions

- **Archive leaves a tab that stays open** (above). The brief named close, snooze, replace and move;
  archive was left to judgement. A user who switched a tab off said "keep this"; archiving the
  thread is about the thread.
- **Moving a thread leaves it behind**, read from "it stays where it is when its owners close"; a
  move is one of the put-away paths in the ownership note.
- **The probe for measuring** renders the noun, a dot-sized spacer, the name and the words with the
  row's classes; it has no test ids of its own except `data-fit` markers, so the row's tests see one
  of each part.
- **NAME_MIN_PX = 64**: about eight characters at the row's size, enough to recognise a name; the
  sketch at 480px shows the name "cut harder" with the words still there, which this gives.
- **Pages get `ContextMenuCheckboxItem` too.** `components/ui` is also the page library's `@cf/ui`,
  so adding shadcn's checkbox item to the context menu adds it to pages (`internal/pagelib/dist`
  rebuilt, a line in the pages skill's `reference/components.md`). Additive.
- **The menu item for every linked kind**: the brief says "the same item in the tab's right-click
  menu"; most linked surfaces had no menu, so `TabContextMenu` builds one for a linked tab.

## Differences from the sketches

- The switch is shadcn's `Switch` at its default size (32x18), the size of every other switch in
  the app, where the sketch drew a 22x13 one. It shipped at size sm (24x14) first, the only sm
  switch anywhere, and a user found it ugly: the thumb fills the track's height at that size. Its
  colours are the theme's (`bg-primary` on, `bg-input` off), not the sketch's accent.
- The terminal at 480px in sketch 2 showed the folder hint ("…/gui/frontend") with its words dropped;
  the hint text is gone (the brief), so the words stay at 480px and drop only where Reset, the name
  and the words no longer fit (the 300px terminal pane).
- The words and the switch have no hover tint (the sketch's `.tg` had one, and so did the first
  version): the pair reads as a Settings switch with its label, and the pointer cursor is the cue.

## Tests

- Go op cases: `set_closes_with_thread-{off,on,not-linked}`, `close_thread-stays-kept-open` (its own
  and a child's tab stay, one on closes), `open_thread-panes-replace-stays`, `move_thread-stays-stays`,
  `archive_thread-stays-open`, and the starting values `open_surface-user-no-owner-starts-off`,
  `-user-owner-open-starts-on` (a child's tab while the lead is open), `-thread-no-owner-starts-on`,
  `-existing-keeps-switch`. The mock runs the open_surface and set cases too. The property test's
  op generator leaves the new op out (it would shift every seeded sequence, the gotcha
  `threads-open-as-1-rules.md` records).
- Go command tests (`commands_tab_closes_test.go`): toggle, set, refusal of a thread's own tab, a
  thread naming no tab; the starting value through `terminal.new` from the user with the thread
  open and closed, and from the thread itself.
- vitest: `shell/linkedRowFit.test.ts` (the order things give way, a short name);
  `components/shell/closesWithThread.test.tsx` (the switch on and off, the verb and its args from
  the switch and from its words, the measured row at 640, 480 and 300px with the tooltip only when
  the words drop, the menu item checked and unchecked, after a terminal's own items, none for an
  unlinked tab); `linkedTabs.test.tsx` (the terminal row shows Reset alone, the folder in its
  tooltip).
- e2e `shell-closes-with-thread.spec.ts`: the row's real geometry at 480px (name cut, words shown,
  nothing spills) and in a 300px terminal pane (words gone, switch and Reset inside the row, the
  switch's tooltip); SHOTS for the PR (normal, long name, 480px, terminal at 300px, dark and light).

## Rebased onto next thread after close

`next-thread-after-close.md` (#946) landed on main first: when the user's close, snooze or pane
close takes away the last thread open in a space, a Next thread's tab takes the closed tab's
place. Its paths (`closeForNext`, `close_pane`'s `paneForNext`, `snooze_thread` given Next) put
away through `putAway`, so the one `closesWith` check covers them: a tab with the switch off stays
there too. Closing the pane itself still closes every tab in it, switch or not, with or without
Next. The mock's Next paths go through its `closesWith` as well. Op cases:
`close_thread-next-stays-kept-open`, `snooze_thread-next-stays-kept-open` (the tab that stays
stays, the one on joins the set) and `close_pane-next-stays-kept-open` (the mock runs it too).

## End to end

On a scratch dev daemon (`make drive DAEMON=dev`, Panes): a lead and a child
(`thread new --no-project --created-by`), the lead open, a terminal of each opened as that thread
(`terminal new`): both started on. In the browser, the child terminal's row read "Terminal of Lead";
a click on its switch turned it off. `thread close <lead>`: one linked tab remembered (the lead's
terminal), the child's stayed open where it was; `thread open <lead>` brought the lead's back
beside it. `tab closes-with-thread <child's tab>` toggled it on again; on the lead's own tab it was
refused. With the lead closed again, `ui focus terminal --id <lead's terminal>` from the user gave
it a tab that started off; its tab's right-click menu showed "Closes with thread" unchecked, and a
pick turned it on (`layout show --json`).
