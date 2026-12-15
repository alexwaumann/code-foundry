# The shell: spaces, panes and linked surfaces

The agreed model for the window shell that replaces the main pane, the side panel and the bottom
panel. It was settled over six throwaway prototypes and two rounds of in-app sketches. This file is
the specification the build works from: a change to behaviour changes this file first.

The work lands on the `shell` branch as a series of pull requests and reaches `main` in one merge,
when the first working version is whole. Nothing partial is released.

## Words

- **Space**: a named layout with its own thread list. The top bar switches between spaces.
- **Pane**: one tile of a space. It has a tab strip.
- **Tab**: one surface in a pane.
- **Surface**: what a tab shows: a thread, a diff, a file, a pull request, a terminal, the Pull
  Requests page, the Projects page, and later a plugin's.
- **Linked surface**: a surface that belongs to a thread (its diff, its files, its pull requests,
  its terminal tabs).
- **Preview tab**: a temporary tab of an archived, snoozed or child thread, opened by the user's
  click on it in the window, which the next preview in its space replaces ("Preview tabs").

## Structure

- **Top bar**, always visible, laid out on its own (no alignment to the sidebar): app name, sidebar
  toggle, back and forward, then the space tabs, then "+". A space tab shows a small icon drawn from
  that space's real pane layout, its name, and a count when threads in it need the user. Nothing
  between the sidebar toggle and back and forward comes and goes: they never move. In the icon a
  pane the user collapsed is a thin bar along its place (a rail's share of the icon), and the
  panes beside it take its room, as in the grid.
- **A space** owns a pane layout and a thread list. A thread lives in exactly one space. Archived
  threads are shared by all spaces.
- **Panes** tile the whole content area: no operation leaves a gap. The layout is one tree of
  proportions; resizing the window only scales it, and there are no per-display snapshots.
- **Dividers.** The gap between two panes (or two columns or rows) is a divider: dragging it moves
  room from one side to the other, and the arrow keys move it when it has the keyboard. It stops
  when the side being shrunk reaches its minimum (each pane in it held at its minimum, a
  folded pane at a rail's thickness); it never folds or collapses a pane. A drag starts from what
  is drawn, not from the stored proportions (a pane held at its minimum is drawn wider than its
  share): the divider does not jump when it is grabbed, and when it is let go the split's open
  sides keep the proportions they were drawn at (a side that is all folded keeps its stored one).
  A run of rails (folded or collapsed) between two open panes acts as one divider: every divider
  in the run, on either side of a rail or between two, moves room between the nearest open pane
  on each side, and the rails ride along with the edge, keeping their stored sizes for when they
  open. The rail itself is not a handle: it opens its pane. A divider with rails only on one side
  (a rail at the edge of its split) never moves.
  The cursor says how it can move: the resize cursor when it can go both ways, the one-way resize
  cursor (pointing the way it can still go) when one side is at its minimum, and `not-allowed`
  when it cannot move at all (both sides at their minimums, or no open pane on one side); then a
  drag does nothing and the divider shows no handle.
- **Any surface can be a tab in any pane.** Tabs drag to reorder, to another strip, or to a pane's
  edge to split. A whole pane drags by its strip: onto an edge, onto another strip to merge, onto the
  outer edge of the grid, or onto a space tab. Any tab is draggable, active or not. Over a pane's
  body, each of its four edges is a drop zone a third of the body deep (at most 320px for left and
  right, 260px for top and bottom), and the middle that is left adds to the pane. The grid's outer
  edge is a thin band of its own (10px inside, 24px outside). Only drops whose result fits are
  offered ("Room for panes"): an edge whose split would not fit is not a zone, and its part of the
  body adds to the pane like the middle, with the same highlight (a left or right split may be
  unavailable while a top or bottom one fits, and the other way round); an outer edge whose result
  would not fit is not a target; a pane that holds only terminals is no target at all for a tab
  that would raise its minimum when the result would not fit (other panes take the tab as usual).
  A drop on a
  pane's edge splits that pane in half; a tab or pane dropped on the grid's outer edge takes its
  kind's default size (a pane's: its active tab's kind) as a share of the grid along that axis,
  raised to the kind's pixel floor while the rest keeps room. A pane that is joined is never resized.
  While a drag is on, the highlight is the rectangle the tab or pane will be drawn at after the
  drop, minimums held and rails folded as they will be then: on a pane's middle or a rail too (the
  pane takes the dropped tab and the focus, so a rail opens). A place in a strip shows its bar.
- **The focused pane is marked**: its border takes a tint of the theme's accent colour. Only one
  pane has it, and it moves with focus.
- **The tab is the title.** The active tab shows its full name; others may shorten. A tooltip shows
  only a name that is cut off. Tabs go icon-only when the strip is tight. What a surface repeats in
  its own body is decided per surface; do not stack a second title band under the strip by default.
- **Pull Requests and Projects are surfaces**: one of each per space. Their sidebar rows (and rail
  icons) run the page's command, which focuses its tab or opens one (`docs/notes/sidebar-page-rows.md`).
- **The composer** is a tab. Each space has at most one EMPTY composer: New thread focuses it if
  the space has one, and otherwise opens one where a thread's own tab opens ("Where a thread's own
  tab opens", below), or in the pane whose "+" asked. Sending from a composer turns it into the
  thread's tab.
  - **Drafts.** Once something is typed, the composer is a draft with its own identity: New thread
    then opens another, empty composer, so a space can hold several drafts. A draft that is emptied
    again is the space's empty composer again (if the space already has another empty one, the one
    without focus closes). Drafts and their text survive a restart, and so does the text typed
    and not yet sent in a thread's own composer (until it is sent, or the thread is archived or
    removed).
  - **In the sidebar**, a space's drafts are listed at the top of Active, below the pinned threads,
    and are drawn so that they read as drafts: a light amber tint behind the row at all times (not
    only on hover), stronger on hover. A draft row has a thread row's lines: line 1 the project
    with its icon as a thread row shows it ("No project" with its icon when the draft has none),
    with Discard on hover; then the title, the draft's label ("Untitled draft", muted, while it
    has none); then, where a thread shows its branch, the pencil icon and "Draft". A click
    focuses the draft's tab, or opens it where a thread's own tab opens when its tab is closed. Closing a
    draft's tab keeps the draft (and cmd+shift+t reopens its tab like any other); the row can
    discard it. The empty composer is not listed.
  - An empty composer that is the only tab in its space is ephemeral: opening a thread replaces it.
    Once the space has other tabs or panes, it stays when focus moves away. A draft is never
    replaced.
- **Removing a space** always drops its tabs and panes and ends its unlinked terminals. A dialog asks
  what to do with its threads: move them to another space (they appear in that sidebar, nothing
  opens) or archive them all. A moved thread is closed as closing its tab closes it: its linked tabs
  in the space join its remembered set, its terminals keep running, and they come back, placed
  fresh, when it is opened in its new space. Archiving them ends their terminals, as any archive
  does. The last space cannot be removed.
- **A pane's "+"** opens a menu of surfaces, built with the app's existing dropdown and submenu
  components. With a thread tab active it has a submenu for that thread's surfaces, then the general
  ones (new thread, terminal, Pull Requests, Projects), then under a Plugins label the plugin
  surfaces of no thread that can show (a thread's plugin surfaces are in its submenu;
  plus-menu-plugins.md). Without a thread it has no submenu. The choice always opens in that pane, except that a linked surface which is already open is
  focused where it is. One exception to the menu: in a pane that holds only terminals, while
  anything else there would not fit ("Room for panes"), the menu lists only terminals. A thread
  pane's "+" under Panes and Single is named "Open" and differs ("A thread pane's header", under
  "Threads open as").
- **Reopening closed tabs.** cmd+shift+t reopens the most recently closed tab or pane of the
  current space.
  - **What is recorded.** What the user closes: a tab (cmd+w, its ×, a middle click, Close in its
    menu, a thread's Close in its header menu) and a pane (cmd+shift+w, Close in its menu), and
    the same verbs run from the CLI outside a thread. A close made from inside a thread (a
    model's) is not recorded. Nothing closed as the consequence of something else is recorded on
    its own: the linked tabs that close with their thread (they are in its remembered set), a
    thread archived, snoozed or moved, a space removed, a terminal whose shell exited, a composer
    replaced by its thread, smart swap. The space's empty composer is not recorded (New thread
    makes one), and neither is a preview tab, whether a new preview replaced it or the user
    closed it ("Preview tabs").
  - **An entry.** Closing a tab records the tab, the pane it was in and its place in the strip,
    and, when it was its pane's only tab, where that pane sat. Closing a pane records the pane
    with all its tabs, which one was active, and where it sat (beside which panes, on which edge,
    at what share). Closing a thread's tab is one entry: its linked tabs go to its remembered set
    as always. A pane that held a thread's tab keeps the thread's tab in its entry; that thread's
    linked tabs go to its remembered set.
  - **The history** is per space, newest first, at most 20 entries, and lives in the daemon's
    layout, so it survives a restart. Removing a space drops its history.
  - **Reopening** takes the newest entry that can still be reopened and drops it:
    - A tab goes back into its pane at its old place while that pane is in the space. When its
      pane is gone and the tab was its only tab, the pane is rebuilt where it sat, as a pane is.
      Otherwise it is placed by the usual rules: a thread's tab where a thread's own tab opens, a
      linked surface by the placement rules, anything else in the focused pane.
    - A pane comes back with its tabs, its active tab and its share, beside the panes it sat
      beside while one of them is still in the space. Otherwise it goes on the right edge of the
      whole pane area at its active tab's default size (as a pane dropped there), or is the only
      pane of an empty space. A pane that would not fit open ("Room for panes") comes back
      collapsed, with the focus, and the result says so; so does a tab whose pane is rebuilt.
      A tab whose old pane can no longer take it (a pane of terminals it would not fit in) is
      placed by the usual rules instead.
    - A thread's tab opens the thread: its remembered set comes back as when it is opened from
      the sidebar.
    - A terminal's tab starts a fresh shell where the old one was started: the thread's checkout,
      linked to that thread again, or the home directory for a free terminal. It keeps a manual
      name. There is no "Run again" line.
    - A draft's tab opens the draft again while the space still lists it.
    - What is open again (the same identity) is focused where it is, and its entry dropped.
    - Skipped and dropped, and the next entry tried: an entry whose thread was archived or
      removed or now lives in another space, whose file is gone, whose draft was sent or
      discarded, or whose tab no longer has a valid identity. In a pane's entry only such tabs are
      left out, and the pane comes back with the rest.
    - The reopened tab (a pane's active tab) takes the focus, and the keyboard follows it.
    - With nothing to reopen nothing happens; the CLI says so.
- **Small windows.** Every pane has the same minimum size, 480×400px, whatever its tabs are. The
  one exception is a pane all of whose tabs are terminals: 300×220. A pane that holds a terminal
  and anything else takes 480×400. The minimum depends on every tab in the pane, not on the active
  one. When the panes cannot all keep theirs (a window made smaller, a collapsed pane opened, a
  layout from before "Room for panes"), panes fold, by one rule for widths and heights:
  - **What a fold looks like.** A pane folded in a row is a rail 36px wide and as tall as its place;
    a pane folded in a column is a strip 36px tall and as wide as its place. Both show the tabs'
    icons, mark the selected one and carry the status dot; a click on an icon unfolds the pane on
    that tab, and a click anywhere else on it that is not one of its buttons unfolds it on its
    selected tab, as a click on that icon does (another pane may fold). The whole rail takes a light
    hover tint to say it is clickable, the selected icon a step stronger on it; no animation, and
    the rail adds no tab stop (the keyboard keeps to its icons and buttons). A column is narrower
    only when every pane in it folds, and a row is shorter only when every pane in it folds.
  - **Which fold, in what order.** A pane the user collapsed is always folded and is not in this
    order (see "Collapsing a pane"). The others: panes without a thread tab first, then panes with
    one; within each, the least recently focused first (never focused before any that was, and
    among equals the later in layout order). The focused pane and the pane holding the focused
    tab's thread's tab never fold on their own.
  - **How far.** Panes fold in that order until every open pane keeps its minimum. A fold counts even
    when it does not help on its own (the first pane of a column folds before the column can narrow).
    Then the folded panes, the last folded first, unfold again wherever the rest still keep their
    minimums. So an open pane is never narrower or shorter than its minimum while another pane
    could still fold.
  - **When folding is not enough.** If even the panes that never fold cannot keep their minimums
    with every other pane folded, those (at most two: the focused pane and its thread's) share what
    is left in proportion to their minimums, so each falls short by the same fraction; no other pane
    is drawn short (one that would be stays folded), and the grid never scrolls or spills. Chosen
    because those two are what the user is looking at, a surface and the thread it belongs to, and
    folding the thread's pane as well would hide the one the user asked to keep; at the window's
    minimum size with the default sidebar one open pane fits whole beside a folded column.
  Rails unfold when there is room (never one the user collapsed). The stored layout does not change. A thread's pane left narrower
  than its minimum keeps its header on top: what does not fit under it (the composer too) is
  cut, never drawn over it.
- **Room for panes.** A space holds only as many open panes as fit. An action that would add an
  open pane, or raise a pane's minimum (a tab other than a terminal joining a pane of terminals),
  is offered only when the result still fits: every open pane keeps its minimum in the pane area
  as it is now, with the panes the user collapsed counted as their 36px rails or strips and no
  pane folded automatically. Proportions do not matter: the result fits when the tree's minimum
  (each open pane's minimum, each collapsed pane's 36px and the 12px gaps, summed along each
  split, the largest across it) is no larger than the pane area. Collapsing a pane is how the
  user makes room. When the result would not fit:
  - **Drags**: the edge zones and outer edges that would not fit are not offered (see the drag
    rules above); a pane of terminals is not a target for a tab that would raise its minimum.
  - **Placement** (a thread or its model opening a surface, a sidebar click, the "+" menu's
    linked surfaces, a thread's remembered set coming back): the rule that would open a new pane
    is skipped and placement goes on to the next rule, ending with a tab in the thread's own
    pane; a pane of terminals that would not fit the tab is skipped like a pane without room. A
    tab that goes to the focused pane goes, when that pane cannot take it, to the most recently
    focused open pane that can (to the focused pane all the same when none can).
  - **Commands** that split or add a pane (split a pane, move a tab or pane onto an edge, move a
    pane into another space, add a tab to a pane of terminals it would not fit in) refuse: "no
    room for another pane here: collapse or close one first". A space's first pane always fits.
    Reopening a closed pane brings it back collapsed instead (see "Reopening closed tabs").
  - **Always allowed**, with automatic folding to cope as for a small window: opening a pane the
    user collapsed, a drop onto a collapsed pane (it opens), a window made smaller, a layout
    restored from before this rule, the first load's import.
  When a pane grows to its minimum (a pane of terminals that takes another kind of tab), its
  neighbours give up the room by holding it at its minimum; the stored proportions do not change.
- **Collapsing a pane.** The user can fold any pane on demand, to hide it and give its room to the
  others, in a row or a column: cmd+shift+m (`pane.collapse`) toggles the focused pane, the
  collapse button in the pane's strip (beside full screen) collapses it, and the same verb with a
  pane id works from the palette and the CLI.
  - **It is the user's.** The daemon's layout keeps the choice per pane, so it survives a restart,
    and the pane stays collapsed until the user opens it again. It looks and behaves as a fold of
    "Small windows": a rail in a row, a strip in a column, by the same rule (a column narrows only
    when every pane in it is folded, a row gets shorter only when every pane in it is folded), with
    the tabs' icons, the selected one marked and the status dots; its expand button sits where a
    rail has full screen, beside it. The room it frees goes to its neighbours by the stored
    proportions, which do not change: opening it again gives every pane its old size. Automatic
    folding goes on for the other panes; a collapsed pane is never one that unfolds.
  - **The last open pane** of a space cannot be collapsed: the verb refuses and says why, and the
    button is disabled with the reason in its tooltip. The layout keeps it so: when the last open
    pane goes (closed or moved away), the pane that takes the focus opens.
  - **Focus.** Collapsing the focused pane hands the focus on as closing a pane does: to the most
    recently focused pane that is open. The focus may still rest on a collapsed pane: the direction
    keys reach it as they reach a rail (as drawn), and focus it without opening it, so the next key
    goes on from it; with shift they swap it with its neighbour, still collapsed. While it has the
    focus its border is the focused one and the keyboard is on its selected icon; cmd+shift+m, Enter
    on that icon, or a click on the rail opens it.
  - **Opening it.** A click on one of its icons opens it on that tab; a click anywhere else on the
    rail that is not one of its buttons opens it on its selected tab, as its expand button does;
    cmd+shift+m while it has the focus; its expand button; `pane.collapse --off` from the CLI. Opening from the user takes the
    focus; from a thread's model it does not.
  - **What opens it by itself.** An action that gives one of its tabs the user's focus opens it:
    a sidebar click on a thread whose tab it holds, an "already open" surface focused there,
    cmd+shift+t reopening into it (unless the pane it rebuilds would not fit open), a tab or pane
    dropped into it. The direction keys and full screen do not. An action that does not take the user's focus (a
    thread's model opening a tab there, smart swap) leaves it collapsed: the tab becomes its
    selected one, and the icon carries the status dot as on any rail.
  - **Full screen** from its rail shows the pane over the whole area; leaving full screen leaves
    it collapsed again (full screen never changes the stored choice).
  - **Drops.** A collapsed pane is one target as a whole, as a rail is: a tab or pane dropped on it
    joins it and opens it, and the highlight is the rectangle the pane is drawn at once it is
    open. A drop beside it or on the grid's outer edge leaves it collapsed.
  - **What keeps it.** The choice is the pane's and goes where the pane goes: closing a thread
    whose linked tabs it held (while the pane keeps a tab), smart swap, a pane moved by direction
    key or drag, a pane moved to another space (where it opens if it is the space's only pane). A
    pane that comes back from cmd+shift+t comes back open while it fits ("Room for panes"),
    collapsed when it does not.
- **Full screen** (one pane over the whole pane area): the top bar and the sidebar stay. Pane focus,
  move and collapse keys do nothing while it is on. Escape leaves it from anywhere but a terminal (the shell's own Escape;
  cmd+shift+enter leaves from there), a menu or dialog, and a prompt that has a use for the key: an
  open completion or history card, dictation, or the floating composer (which collapses first). An
  empty composer's Escape back to its project's page waits until full screen is off. When the tab is a linked surface, the thread's own composer
  floats over it: collapsed to a pill, expanded on demand, with the thread's chip centred above it.
  The pill and the chip are one button: a click toggles collapsed and expanded, and a press that
  moves drags it, in either state, without toggling. It has no other collapse control. It always
  opens at the same spot; a drag lasts until full screen ends; the draft is kept per thread.
  For a child thread's surface it writes to the lead: the user talks to the lead and the lead to
  its children. The target is the nearest thread up the creator chain, starting with the surface's
  own, that has a thread tab in the current space (any pane, shown or behind another tab, a
  preview too), else the lead at the top of the chain. It follows tabs opening and closing while
  full screen is on, and the chip always names it (docs/notes/floating-composer-lead.md).

## Linked surfaces

- A linked surface is an ordinary tab. Its title is its own name. A quiet row under the strip names
  its thread ("Diff of ● thread") and is the link back; a hover on the tab names the thread too. Names
  are always looked up from the thread id.
- **Identity.** Each surface type says what makes two of its tabs the same, and opening one that is
  already open focuses it: a diff is one per thread and checkout (a workspace thread has one per
  repository), a pull request tab one per pull request, a file tab one per path. "New terminal" always
  makes a new tab. The quick terminal is one per thread.
- **Live and dormant.** The link is by thread id and never needs repair. It is live while the thread
  is open in the same space: smart swap, closing with the thread, and restoring apply. Otherwise it is
  dormant: the row still names the thread and takes you to it. A linked tab may be dragged to another
  space by itself and waits there.
- **Owners.** A linked tab's owners are its thread and every thread up that thread's creator chain
  (the thread that created it, that thread's creator, and so on: a child's diff is its lead's too).
  The link stays the thread that opened the tab; the row names the lead (docs/notes/linked-names-lead.md).
  A thread whose creator was removed is its own lead; a creator cycle ends the walk. Closing,
  restoring and moving go by owners (docs/notes/linked-tabs-ownership.md).
- **Closes with thread**, one switch per linked tab, at the right end of the row under the strip
  (the words "Closes with thread" and a small switch) and as a checked item in the tab's context
  menu (`tab.closes-with-thread`). On: the tab closes and comes back with its owners, as below.
  Off: it stays where it is when they close, are replaced, snoozed, archived or moved to another
  space; it is still linked (the row names the thread and takes you there, smart swap is
  unchanged), it is just never put away. It starts on when the tab opens while an owner of it has
  its tab open in that space (whoever opened it); off when the user opens it while none does (a
  pull request from the Pull Requests page or a closed thread's menu that happens to be linked).
  A thread's own call for a surface while its tab is not open starts on. A tab switched off and
  later closed by the user is just closed; a thread reopening restores only what was put away
  with it (docs/notes/tab-closes-with-thread.md).
- **The row as the pane narrows.** One rule, in the order things give way: the thread's name is cut
  with an ellipsis (its full name in a tooltip only while cut), down to a minimum; then "Closes
  with thread" drops its words and keeps the switch, which then names itself in a tooltip; only
  then is the name cut further. The kind ("Pull request of"), the status dot, "· in <space>", a
  terminal's Reset and the switch never drop.
- **Placement** of a linked surface opened by a key, a menu or the palette, in order:
  1. It is already open in this space: focus it.
  - **By kind** (smart placement on; `docs/notes/placement-by-kind.md`): a pane holds a tab of the
    same kind for this thread: add a tab there, after the last of them. Otherwise, for any kind but
    a terminal, a pane holds a tab of the same kind for any thread or for none: add a tab there,
    at the end. A pane holding this thread's linked tabs wins, then the nearest to the thread's
    pane; a collapsed pane and one that cannot take the tab ("Room for panes") are skipped. "Same
    kind" is the exact kind: two plugin surfaces of different kinds are not the same kind. A
    terminal never joins another thread's terminals by kind; it keeps the rules below.
  2. A pane holds this thread's linked tabs: add a tab there.
  3. A pane next to the thread's pane holds linked surfaces (any thread): add a tab there. Sides in
     order: right, left, below, above.
  4. Any pane in the space holds linked surfaces: add a tab there.
  5. There is room: a new pane to the right of the thread's pane (a split of that pane, not of its
     column), at the surface type's default size. "Room" means the result fits ("Room for
     panes"): the thread's pane, the new one and every other open pane keep their minimums.
  6. Otherwise: a tab in the thread's own pane.
  In 3 and 4, a pane that already holds a linked tab of this thread wins, then the nearest. Threads and
  other surfaces may share a pane: a pane that also holds a thread tab counts like any other. A pane
  that is joined is never resized. In 2 to 4, a pane of terminals that a tab of another kind would
  not fit in (its minimum would rise and the result would not fit) is skipped. Terminal tabs follow these
  same rules: there is no separate rule for terminals and no "below" default.
- **What a thread opens** while it is not on screen opens when the user goes to it: nothing in the
  window changes before then. On screen means its tab is in front in a pane of the current space that
  is not collapsed, focused or not; a thread whose lead is on screen counts too. The op that brings
  the thread (or its lead) on screen places its tabs by the rules above, in the order it opened them,
  without the focus; a tab that is open already comes to the front then. The thread is answered as
  for any other open. The user's own opens, `--focus` and tabs of no thread open at once
  (`internal/layout/opened.go`).
- **Where a thread's own tab opens** (a sidebar click, `thread.open` from the CLI or a link, a new
  thread's tab, the New thread composer and a draft's row, a reopened thread tab whose pane is
  gone), when nothing chose a pane, by **smart placement**:
  1. the focused pane, if it has a thread open: a thread's own tab or a composer among its tabs,
     active or not (a pane of linked surfaces, pages or plugin surfaces alone does not count);
  2. otherwise the open pane that has a thread open nearest the focused pane (the distance between
     centres placement ranks by, then layout order), skipping a collapsed pane and one that cannot
     take the tab ("Room for panes");
  3. otherwise (no pane of the space has a thread open) the focused pane, unless it holds only
     terminals and the thread would not fit there: then the most recently focused open pane that
     can take it (the focused pane all the same when none can).
  The focus follows the tab into its pane. A pane that was chosen wins: a pane's "+" menu
  (`--pane`), a drop, a tab already open (focused where it is), a composer the thread is sent
  from. On by default; a user setting (`layout.smart_placement`, Appearance › Panes): off, only
  rule 3 applies. The same setting turns placement by kind off.
- **A surface that belongs to no thread** (a checkout's diff opened from Projects, a pull request
  opened from Pull Requests) opens as an unlinked tab. With smart placement on it goes by kind
  first, as a linked surface does (ranked from the focused pane): a pane holding a tab of its
  kind, of any thread or none; a terminal of no thread never does. Otherwise it opens in the
  focused pane, which is the pane of the page it was opened from.
- **Smart swap.** When a thread tab gains focus, every pane whose active tab is another thread's
  surface of the same type switches to this thread's, if that one is already open in that pane.
  Nothing is opened, moved or closed. On by default; a user setting. Under "Threads open as"
  Panes or Single it is on whatever the setting says (the setting's value is kept).
- **Closing a thread** (its tab) closes the linked tabs in its space that it owns, that have Closes
  with thread on and that, after the close, have no owner with its own tab open in that space (a
  child's diff closes with its lead
  unless the child's tab is open there; the child's diff stays while the lead's tab is open), and
  remembers which were open and where. Tabs that close in one step with several of their owners
  (a pane holding a lead and its child) go with the nearest. Opening the thread again restores them,
  its descendants' tabs too: into their old panes when the thread is back in the pane it was in,
  otherwise placed fresh beside it. A pane of theirs the user had collapsed comes back collapsed.
  Terminals closed this way keep running. No setting, only the per-tab switch. Every way a thread's tab leaves a space
  follows this rule: closing it or its pane, a replace under Panes and Single (the thread taking
  the pane counts as open: a child replacing its lead keeps its tabs), the next thread taking a
  closed thread's place (it counts as open the same way: "Closing the last thread"), a preview replaced, a
  snooze, moving the thread to another space (the tabs move with it instead of closing) and
  removing the space.
- **A thread whose tab is not open** can still have its surfaces opened from its sidebar menu
  (Open ▸ …); they go by kind first (smart placement on, ranked from the focused pane), else to
  the focused pane. For an open thread the same menu follows the placement
  rules. Plugins will add thread actions to this menu. A thread's own call for its surface while its
  tab is not open goes the same way, by kind or else to the focused pane of the thread's space,
  behind the tab shown there when it lands in the focused pane, and the thread is told where; before any window has loaded the layout, the first load takes it
  into the thread's remembered set instead, and the thread is told that.
- **Moving a thread** to another space takes the linked tabs that are in its space and would close
  with it there (above). Archiving closes its linked tabs everywhere (not those with Closes with thread off) and ends its terminals; the
  tabs of threads it created that would close with it go to their own thread's remembered set
  instead (their terminals keep running), as do the records of theirs its set held. Archiving
  those threads too ends them. Snoozing (until a time, or saved for later)
  closes the thread's tab and its linked tabs exactly as closing the thread's tab does: the linked
  tabs join its remembered set and the terminals closed this way keep running, as do its quick
  terminal and Claude itself (docs/notes/snooze-without-teardown.md). When the thread stops being
  snoozed (unsnoozed, its snooze ends, the user's message), its tab goes back where the snooze
  closed it, without taking the focus, and its set comes back beside it as opening it restores a
  set, over the same terminals; when its tab was not open at the snooze, the set waits for its tab's
  next open. A tab opened while the thread is still snoozed (a preview or a kept tab) shows only the
  conversation and brings back nothing yet: the set comes back beside it when the snooze ends.
- **A pane a put-away empties stays.** When an archive or a snooze (from anywhere: this window,
  another, the CLI) closes a thread's tab that was its pane's only tab once its linked tabs are
  out, the pane does not close: the space's empty composer (New thread) takes the tab's place, in
  front and with the focus the tab had (moved from another pane that holds other tabs too; when it
  is alone in a pane of its own, the space already shows it and the pane closes as before). A pane
  with other tabs shows its next one. When the snooze ends, the tab goes back in place of that
  composer while nothing was typed in it, else beside it (docs/notes/put-away-undo.md). When it
  was the last thread open in the space and the user put it away from the window, the next thread
  takes its place instead ("Closing the last thread").
- **Closing the last thread.** When the user's own action in the window closes a thread's tab or
  its pane in the current space (cmd+w, a tab's ×, Close in a menu, cmd+shift+w, archive, snooze,
  save for later, remove, one thread or several), and no other thread's tab is still open in the
  space, the window opens another thread in its place: the same pane, the same place in the strip,
  in front and with the focus when the closed tab had them. The pane neither closes nor moves, and
  no New thread composer shows in between. Which thread, from the sidebar as drawn at that moment:
  1. a thread under Needs you (its set and scope), the one that has waited longest;
  2. else a finished thread the user has not read, the newest;
  3. else the Active row below the closed thread, else the row above.
  Only threads of the space count (an ask in another space is skipped, even with Needs you showing
  every space); never a child thread, a snoozed or archived one, a draft, or a thread being closed.
  Several put away at once are all gone for the pick, and the one whose tab had the focus is the
  one replaced. With no such thread, the space shows New thread as before. While another thread's
  tab is open in the space, the focus returns as it always does (the most recently focused tab,
  which may be a page rather than that thread). The opened thread brings back its remembered set as
  any open does, and counts as open for the closed thread's linked tabs: those it owns stay (a
  child's diff stays when its lead takes the child's place), as for a replace under Panes. A close from elsewhere (the CLI, another window, a plugin, a thread putting itself
  away) opens nothing. Undo after a put-away puts the thread back in its place with the focus it
  had: under Tabs beside the thread that took it, under Panes and Single in place of it. Under
  Panes and Single a snooze's own wake cannot share that pane, so it leaves the woken thread closed
  (docs/notes/next-thread-after-close.md).
- **The thread's header** in a pane holds the branch chip, the thread info toggle and one three-dot
  menu with submenus (Open, Move to space, rename, snooze, archive, close).
- **Thread info is per thread.** The toggle (and cmd+shift+i, for the focused tab's thread) shows or
  hides that thread's card only. The choice is kept with the thread in the daemon's layout, so it
  follows the thread across panes, spaces and restarts. A thread never toggled shows its card or
  not by a user setting (on by default). The card shows beside the conversation only when the pane is
  wide enough for it; in a narrower pane the toggle opens it as a temporary overlay instead, and
  showing the overlay turns that thread's card on for when the pane is wide again.

## Threads open as

The sidebar is the user's thread switcher, so thread tabs are a second list of the same threads.
A user setting (`layout.threads_open_as`, Appearance › Panes) says how a thread opens: **Tabs**,
**Panes** or **Single**. Panes is the default of a new home; a home from before keeps Tabs
(`docs/notes/threads-open-as-3-default.md`). The decisions are in
`docs/notes/threads-open-as-1-rules.md`.

- **Tabs**: everything above, unchanged.
- **Panes**: a pane that shows a thread (a **thread pane**) holds exactly one tab, that thread's
  (or, while one is written, a composer), and nothing else. Linked surfaces and other tabs live in
  other panes by the placement rules; where a rule would put one in a thread pane (the thread's
  own pane, the focused pane, a "+" of a thread pane, a pane remembered from before) it goes to the
  most recently focused pane of other tabs, else to a new pane on the right of that pane (folded
  when there is no room).
  - **Opening a thread replaces.** Every way a thread opens (a sidebar click, the palette, the
    bell, a Needs you row, cmd+1…9, a link, `thread.open`) puts it in place of the thread of the
    target thread pane: the focused pane when it is a thread pane, else the thread pane focused
    most recently, else a new pane on the left edge of the pane area (or the first pane of an
    empty space). The old thread closes as closing its tab closes it: its linked tabs in the space
    join its remembered set and its terminals keep running; the new thread's remembered set comes
    back by the usual rule, into the panes it was in, so the linked surfaces switch with the
    thread. A thread already open in the space is focused where it is. A replaced thread is not
    recorded for cmd+shift+t (Back reaches it).
  - **A second thread pane** only by an explicit place: a row or tab dropped on a pane's edge or
    the outer edge, `thread.open --beside <pane|thread>` (a new pane on its right), `--split` and
    `--outer`, and a child opened from its lead (a lineage row of the info card, a wake note: on
    the right of the lead's pane, a preview when it would have been a preview tab).
  - **Drops.** A thread dropped on a thread pane's middle or strip replaces its thread. Dropped on
    a pane of other tabs (a sidebar row or a thread's tab), it opens in its own new pane on that
    pane's left: a thread never becomes a tab among other tabs.
  - **No room.** A new thread pane that would not fit opens folded, as a rail.
  - **Back and forward** replace too: an entry whose thread was replaced opens it again in place
    of the one shown, so they are the pane's thread history. cmd+shift+t reopening a thread
    replaces likewise.
  - **The composer** is a thread pane's content while it is written: New thread and a draft's row
    replace the target thread pane's thread with it (a draft whose tab is replaced stays listed);
    sending turns it into the thread in place. A "+" of a pane of other tabs opens it in a new
    thread pane on that pane's left. A thread pane's "+" has New thread beside: a composer in a
    new thread pane on that pane's right, focused, the pane keeping its thread
    (`composer.new --beside <pane|thread>`; the space's empty composer open elsewhere moves there;
    folded when there is no room). cmd+n is unchanged.
  - **Smart swap** is on, whatever its setting says; its row in Settings shows it on and
    disabled, and keeps the user's own value for Tabs.
  - **A thread pane's header.** A pane that shows one thread (or a composer) draws one row in
    place of its tab strip and the thread's header: the thread's icon with its status dot, its
    name, its branch chip; then the "+", the thread info toggle, the thread's menu, collapse and
    full screen. No close button (the row's context menu and the "…" menu have Close). The row
    drags the pane. Panes of other tabs keep their strips (docs/notes/threads-open-as-2-gui.md).
    Its "+" is named "Open", not "Open a tab": nothing it lists opens as a tab in that pane. Under
    a "This thread" label it lists the thread's surfaces at the top level (no submenu: the pane is
    that thread), then New thread beside (no chord), Terminal, Pull Requests, Projects and the
    Plugins list as a strip's "+" has them. A composer's row has no thread's surfaces, and the
    space's empty composer's no New thread beside (it would only focus itself).
  - **Moving a thread** to another space opens it there in place of that space's thread pane's
    thread.
- **Single**: as Panes, with at most one thread pane per space. Every open replaces it, the
  explicit ones too (an edge drop, a child from its lead, a drop on a pane of other tabs); Back
  returns to the thread replaced. `thread.open --beside` and `composer.new --beside` are refused
  with an error that names the setting and says to leave it out. A thread pane's "+" has no New
  thread item (cmd+n and the sidebar replace the one thread shown).
- **Switching.** To Panes, in one layout change across all spaces: each pane keeps its active
  thread tab (else the one focused most recently) and its other thread tabs close as closing a
  thread closes them; other tabs that shared a pane with a thread move together, in their order,
  into a new pane on its right (the thread keeps its pane). To Single, each space also keeps only
  the thread pane focused most recently. Toward Tabs nothing changes. Nothing is deleted: closed
  threads stay in the sidebar with their remembered sets. `layout.threads-open-as.preview --to X`
  says what a switch would close and move, without changing anything; the settings page shows
  it in a confirm dialog before a switch that closes or moves something. A layout stored under one
  mode and loaded under another (the settings file edited while the app was closed) is converted
  as it loads.

## Terminals

- **Quick terminal.** One per thread, inside the thread's pane under the conversation and composer.
  It pushes the content up while the composer and part of the conversation still fit, and overlays the
  bottom of the pane when they do not. Its header shows its directory; when that differs from the
  thread's, a quiet hint offers Reset, which starts a fresh shell in the thread's directory. It never
  resets by itself. The hint is right-aligned and the path shortens so Reset is always visible. A linked
  terminal tab's row under the strip shows Reset alone (no path), with the thread's folder in its
  tooltip.
- **Terminal tabs** are named by what runs in them, with an icon; idle, by shell and folder. A manual
  name sticks until the automatic name is asked for again.
- **Closing a terminal's tab by itself ends the terminal**, linked or not. A terminal whose tab
  closed because its thread was closed keeps running, so reopening the thread brings it back.
  Reopening a closed terminal's tab (cmd+shift+t) starts a fresh shell, as "Reopening closed
  tabs" says.
- A terminal a snooze closed comes back with its thread still running, as after any close of the
  thread. (A layout saved before docs/notes/snooze-without-teardown.md may still hold terminals an
  older build's snooze ended: those come back as fresh shells with their idle name and one line
  with the last command and "Run again", which never reruns by itself.)
- **After a daemon restart** (an update, a crash, a reboot) a shell's tab stays where it was and gets
  a fresh shell in the folder the old one was last in (the thread's checkout, or the home directory
  for a free shell, when that folder is gone). What is on screen starts at once (tabs open in the
  current space, the quick terminal of a thread shown there); the rest when first shown. A command
  that was running comes back as the "Run again" line; a shell at its prompt comes back with none.
  Output, history and environment are not kept; action runs and plugins' terminals are not
  restored (docs/notes/terminal-restore.md).

## Sidebar

- **Collapsed.** cmd+B and the top bar's toggle switch between the full sidebar and a 40px icon
  rail that keeps every section and behaviour (docs/notes/sidebar-rail.md). It is never hidden.
- **Width.** The sidebar's minimum width, which is also its default, lines its right edge up with
  the right edge of the sidebar toggle in the top bar (past the traffic-light gutter, the app name
  and the toggle). The user can widen it; a width stored earlier that is at least the minimum is
  kept.
- Sections, in order: **Needs you**, **Active**, then **Working**, **Snoozed** and **Archived** at
  the bottom as today. A click on a thread adds a tab (or focuses it when it is open); on a
  Snoozed or Archived row the tab is a preview ("Preview tabs"). Active
  keeps today's order (pinned, then the space's drafts, then the threads that call without
  blocking, below, then finished, then idle) and Pin stays in the row's menu.
- **A thread that calls without blocking** is not in Needs you: a thread woken from a snooze, a
  terminal notification or bell, a Claude API error waiting at the prompt, any other attention
  reason ("blocked: …", "continue: …", "menu: …" and unknown ones), and a plugin's attention flag.
  It goes to the top of Active (below the pinned threads and the drafts), most recent first, with
  its status until the user opens it. It does not count in the Needs you number or a space tab's
  count, and cmd+shift+a skips it. A pinned one stays with the pinned.
- **Thread row.** Line 1: project on the left, status or time on the right; on hover the snooze and
  archive controls take that slot. Then the title at full width, up to two lines. Then the branch,
  with the pull request tag and the counts right-aligned. A thread with no project has no third line
  unless it has a tag or counts.
- **Needs you** lists only actionable asks: the user's own threads that are blocked until the user
  acts, by a permission prompt, a question from the model, a plan to approve or a folder trust
  dialog. Never threads started by threads; from every space, and such a thread is not also listed
  under Active. One toggle button switches
  between all spaces and this space; the choice is global. A row is the project and the kind of ask,
  then the same title. It has no buttons.
  - Hovering a row shows a card with the whole ask. A permission has Allow, Deny and "Go to thread".
    A question is never answered in the card: it offers the popup and the thread. The card can be
    entered with the pointer, grows with its content up to a maximum, and then scrolls.
  - Clicking the title opens the popup: recent messages, the ask with today's card (its own field for
    a deny reason), and "Go to thread". It dismisses the hover card until the row is hovered again.
  - With the sidebar collapsed to its icon rail, each row is an icon with the same click, hover card,
    popup and menu (docs/notes/sidebar-rail.md); the top bar has no control of its own.
- **In a pane**, a thread's tab icon carries a status dot in the colour of its sidebar row's status
  icon (blue working, amber needs you, green done, red failed, grey waiting or cancelled; none while
  idle or archived), in a strip and in a rail (docs/notes/tab-status-dots.md). When the pane is too short for the full ask, the ask shows as a one-line strip above
  the composer with the same hover card and popup.

## Preview tabs

- **What a preview is.** A thread tab can be a preview: temporary. Only a tab of an archived or
  snoozed thread, or of a child (a thread another thread created, while that creator exists: the
  sidebar's rule, `lib/inSidebar.ts`), can be one; any other active thread never previews. A
  child is its lead's to manage, so the window does not pull it out as a kept tab on a look. The daemon keeps the flag on the
  tab, so the CLI's `tab.list` and `layout show` mark it.
- **Opening one.** A click on an Archived or Snoozed sidebar row opens the thread as a preview tab
  where a thread's own tab opens (by the same rule). So does every other click in the window that
  opens an archived, snoozed or child thread: a lineage row of the thread info card, a wake note's
  link, a thread or agent search hit, a Needs you card, a notification's link, a prompt in prompt
  history, an Ember board worker, a memory's "by" link, a Projects page thread row. One function
  decides (`stores/openThread.ts`, `previewOnOpen`). A thread's lead opened from it (the parent
  row, the creator link, a wake note from it) is a kept tab even when the lead is a child itself.
  A child whose creator was removed is in the sidebar and opens as any thread of it. Every other
  open is a kept tab: a drop from the sidebar (an open at a place), the CLI without `--preview`, a thread's model,
  a restore, cmd+shift+t. A preview is asked for explicitly (`thread.open --preview`, the user
  only, without a place), and the daemon honours it only for a thread that is archived, snoozed or
  a child; for any other it opens a kept tab. A thread or a page cannot ask for one.
- **One per space.** Opening a preview closes the space's previous preview wherever it is in the
  space. When the previous one is in the pane the new one opens in, the new one takes its place in
  the strip; otherwise the old one closes and the new one opens by the usual rule. A replaced
  preview's linked tabs (opened from its row's menu before it opened) are remembered as a closed
  thread's are.
- **What replaces or closes it.** Only another preview, or the user closing it. Opening an active
  thread, or moving the focus to another pane, leaves it alone.
- **Opening what is open.** Opening a thread that has a kept tab focuses that tab and does not touch
  the preview. Opening as a preview the thread that is the preview focuses it; it stays a preview.
  Opening it any other way (a drop on the grid, the CLI) focuses it and keeps it.
- **What keeps it** (it becomes a normal tab, for good): the thread is unarchived, unsnoozed, or
  its snooze ends; a message is sent to it; it is renamed or pinned; its tab is moved (to another
  place in its strip, another pane or another space, alone or with its pane, or the thread moved to
  another space); one of its surfaces is opened (diff, file, pull request, terminal, quick
  terminal, a plugin's surface); an explicit keep (`tab.keep`, which the window sends for typing in
  its composer, a double click on the tab or its rail icon, and "Keep open" in the thread's
  three-dot menu, since a thread's tab has no menu of its own).
  A message sent to an archived or snoozed thread keeps it by unarchiving or waking it; a child's
  preview is kept by the user's message (typing it in the composer keeps it first), and not by
  one its lead sends.
- **What does not.** Reading: focus, scroll, find, the thread info toggle.
- **How it looks.** A 1px dashed outline in a quiet neutral around the tab, in every state, over
  the tab's usual fills; the name upright and the ordinary thread icon. In a rail, a dashed square
  around the icon. A screen reader hears "<name>, preview".
- **No trace.** A preview, replaced or closed by the user, is not recorded for cmd+shift+t, and a
  replaced one is gone from the focus history (cmd+[ and cmd+] skip it, as they skip a tab that
  closed).
- **Snoozed threads.** Its tab opened while the thread is still snoozed shows only the
  conversation: the remembered set comes back when the thread wakes ("Moving a thread" above),
  over terminals that kept running.
  A child's preview shows only its conversation too: its remembered set (a surface placed beside
  it would keep it) waits for the child's next kept open.
  Archived threads keep no set. An open archived thread's tab moved to another space is an
  ordinary move, and keeps it.

## Keys

| Key | Does |
| --- | --- |
| cmd+n | New thread |
| cmd+t | New terminal tab: linked to the focused tab's thread; from a checkout's shell of no thread (a Projects page's), another in that checkout; otherwise linked to nothing, in the home directory |
| cmd+shift+t | Reopen the most recently closed tab or pane of the space |
| cmd+j | Quick terminal of the thread: open and focus, focus when open, close when focused. From a linked surface: go to its thread and open it |
| cmd+shift+j | Ring: the thread, each of its terminal tabs, the thread. From a view it starts at the first terminal |
| cmd+shift+d | The thread's diff; again from the diff, back to the thread |
| cmd+shift+i | Thread info of the focused tab's thread (per thread) |
| cmd+p | Find a file; it opens as a tab |
| cmd+k | Palette, which opens every surface |
| cmd+w | Close the focused tab (a thread is closed from the space, never archived); focus returns to what had it before |
| cmd+shift+w | Close the focused pane |
| cmd+[ / cmd+] | Back and forward through what was focused, across panes and spaces |
| cmd+shift+[ / cmd+shift+] | Previous and next tab in the pane |
| ctrl+cmd+h j k l, ctrl+cmd+arrows | Focus the pane to the left, below, above, right; with shift, move the pane |
| ctrl+cmd+1…9 | Switch to that space |
| cmd+1…9 | Jump to that thread of the list, as today |
| cmd+shift+enter | Full screen the pane; escape leaves |
| cmd+shift+m | Collapse the focused pane to a rail, or open it again when it is collapsed |
| cmd+shift+n | The popup of the next thread that needs the user |
| cmd+r | Rename the focused tab, where it can be renamed |
| cmd+shift+r | Automatic name: a thread's is generated again, a terminal goes back to its automatic name |
| cmd+b | Sidebar |

The direction keys go to a pane that touches that side of the focused pane, as drawn (rails
included). Of several, the one focused most recently wins (the pane the last direction key left
counts as such, so a key and its opposite come back), then the one sharing the longest stretch of
edge, then the upper (left and right) or the left (up and down). A direction key pressed while a
pane move is on its way to the daemon waits for it to land. A pane the user collapsed is reached
and focused like a rail but stays collapsed ("Collapsing a pane").

The free terminal in the home directory keeps its command (palette: New Terminal in Home Folder)
without a key of its own.

Retired: cmd+shift+e (side panel), cmd+\ and cmd+alt+\ (panel split and its other group), the
bindings for Show Pull Requests and Show Projects (the sidebar rows, the palette and "+" open them), and the old
meaning of cmd+shift+[ and ] (previous and next thread).

## State

The space the user is in is remembered: the app reopens in it, with its layout as it was.

Spaces, pane trees, tabs and each thread's remembered set live in the daemon, so the CLI and a
thread's model can read and change a layout. Every user action is a command. The model-facing verbs
are named `view.open.*`; today's `view.panel.<item>` verbs stay as unlisted aliases for one stable
release.

## First load for an existing user

One empty space, showing the composer. No thread is opened for the user. Every thread stays in the
sidebar with its old side panel tabs and terminals stored as its remembered set, so they come back
when the thread is opened. A terminal that is still running when the import runs keeps running: a
thread's first bottom terminal becomes its quick terminal and the others become linked terminal
tabs. A terminal that no longer exists when the import runs is not carried over, and no fresh shell
is started in its place; after the import, an update's daemon restart brings each shell tab back as
a fresh shell in its last folder ("Terminals", docs/notes/terminal-restore.md).

## Not in this change

Thread colours, drawers inside a thread pane, panes that follow focus, replacing a tab on a sidebar
click under Tabs (beyond an archived or snoozed thread's preview; Panes and Single replace, "Threads
open as"), a file browser surface, content search across files, and the surface contract for plugins
beyond the identity rule above.

## Build

The build is summed up in `docs/notes/shell-build.md`: the step notes in order, where the build
departs from its plan, and what is not in this change. The plan itself (`shell-plan.md`) was
removed before the merge to `main` and is in git history. The interactive toy the plan mentioned
was a reference for algorithms only; where it differed from this file (it placed terminals below
and by family), this file won.

Composer drafts and remembering the current space were added to this file after PRs 1 and 2
were briefed: a small layout PR after PR 2 gave drafts their identity, and the sidebar PR lists
them.

Answers to the plan's open questions that differ from its recommendations: placement may join a pane
that holds a thread tab (question 5); a thread's tab opens in the focused pane (question 2); closing
a terminal's tab ends it (question 6); there is no "thread last viewed" and no change on `main` for
it, the first space starts empty (question 3).
