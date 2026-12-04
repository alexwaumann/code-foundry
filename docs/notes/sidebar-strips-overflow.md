# Sidebar footers, space tabs and pane rails when they overflow

A fuzz pass found four places where the shell ran out of room and hid something the user
needed. Frontend only; no proto, command or setting change.

## Sidebar footers (E1)

Working, Snoozed and Archived are capped at 40, 25 and 30 % of the sidebar body
(archive-threads-2-sidebar.md, snooze-threads-2-sidebar.md). The body includes the menu, Ember's
row and the status row, so with all three open the caps add up to more than the thread list has.
Every footer was `shrink-0` with a fixed height, so Needs you and Active went to 0 px and Archived
was drawn over the status row.

- The footer boxes and their rows may shrink now (`min-h-0`, `shrink`); the inline
  `height: min(content, cap)` is their flex basis. With room nothing changes (one footer open looks
  exactly as before); without, the footers shrink in proportion and their rows scroll. A footer's
  26 px header never shrinks.
- The main list has a floor, `MAIN_MIN_SHARE` = 25 % of the body (never more than its own rows,
  so a short main list reserves nothing): it is the footers that give way.
- The listbox clips (`overflow-hidden`, this caller only; the rail's cards share the component),
  so on a window too short even for the floor and three headers rows are cut inside the list, not
  drawn over the status row.
- Chosen over a JS allocator that measures the list and hands out caps: flexbox computes the same
  shares with no second measurement, and the recorded caps keep their meaning.

## Space tabs (E2)

The strip was `overflow-hidden`, so past about eight spaces (fewer at the 940 px minimum) tabs
could not be seen or clicked, the current one could be off screen, and a hidden tab still took a
drop over "+" or the history buttons.

- The strip scrolls sideways with no scrollbar drawn (as a pane's tab strip does). It is not
  `flex-1`: the bar between "+" and the bell stays the window's drag band. It stretches to the
  bar's height and has 1 px of side padding (its left margin one pixel less, so nothing moves) so a
  tab's focus ring is not cut.
- The current tab (or the one being renamed) is kept in view when it changes or a space comes or
  goes, and when the strip's width changes (a `ResizeObserver` that acts only on a width change,
  so a scroll by hand stays). The arithmetic is `shell/stripScroll.ts` `scrollToShow`, the same as
  PaneTabStrip's active-tab effect, not `scrollIntoView` (which may scroll ancestors).
- A plain mouse wheel (deltaY only) scrolls the strip sideways; a trackpad sends deltaX itself.
- The drag layer clips each space tab's box to the strip (`shell/drag/boxes.ts` `clipBox`) and
  drops tabs with nothing showing. The boxes are measured at a drag's start; the strip does not
  scroll during a drag (dnd-kit's autoScroll stays off).
- `CSS` in SpaceTabs.tsx is dnd-kit's utilities import; the DOM's is `window.CSS.escape`.
- No overflow menu and no shrinking tabs to their glyph (every one-pane space has the same glyph).

## A pane's rail (E3)

The rail's icons, divider and Expand / Full screen buttons were siblings in one clipped box, so
with many tabs the buttons were the part cut off. The icons now scroll in their own box
(`shell-rail-scroller`, no scrollbar drawn); the divider and the controls stay outside it. The
scroller is not `flex-1`: with few icons the controls still sit right under them
(shell-19-rails-fullscreen.md). The tablist role, the focus-request query, the drag layer's
`shell-rail-tab` query and the hover tint stay on the outer box. The selected icon is kept in view
with the same helper on the rail's axis.

## A dragged selection under Panes and Single (E4)

See sidebar-bulk-select.md, "Grid drops": the grid takes a selection only under Threads open as
Tabs. Under Panes and Single each step replaced the one before (a thread pane holds one thread)
and only the last thread stayed open while the preview promised all of them. Opening one pane per
thread from one drag (`thread.open --beside` the previous one) was considered and left out: the
note records "never one split per thread", the preview models one target, and it would be a
feature of its own.
