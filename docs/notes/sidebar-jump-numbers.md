# Sidebar jump numbers while cmd is held

cmd+1..9 jumps to the Nth thread in sidebar order. Nothing showed which number belonged to
which thread. Now, while cmd (Meta) is held alone, the first nine threads cmd+1..9 reach
each show their number.

## Look

- Expanded list: a 22px tile (`rounded-md`), the theme's accent tint (`--cf-accent-surface`,
  digit in `--cf-accent-surface-foreground`), `text-body-sm font-semibold tabular-nums`, the
  bare digit (no cmd glyph). It sits 8px in from the row's right and is centred on the whole
  row, the same on a three-line, a two-line, a Needs you and a one-line Snoozed or Archived
  row.
- While it shows, line 1's right part (the status icon and time, the hover actions, a Needs
  you row's ask, a quiet row's time) is hidden with `visibility`, so it keeps its place and
  nothing on the row moves or reflows. The row carries `data-jump`; the parts it hides use
  `group-data-[jump]/row:invisible` (`components/sidebar/jumpHints.ts` HIDDEN_UNDER_JUMP). A
  quiet row's time is wrapped in a `display: contents` span so the wrapper adds no box.
- Rail: the same tile takes the icon's place; the icon and its pin mark are hidden, not
  removed.
- Rows past the ninth, drafts, and threads cmd+1..9 do not reach get nothing and are not
  dimmed. No animation: the tile shows and goes at once. It is `pointer-events: none` and
  `aria-hidden`.

The accent tint is 10% alpha, and a long title runs under the tile (the title keeps the row's
whole width; it must not move). On a row the tile therefore sits on an opaque layer: the
sidebar colour, then the row's own fill (selected, multi-selected, or hover through
`group-hover/row`), then the tint. It looks like the tint over the row, and nothing under it
shows through. The rail tile has nothing under it (the icon is hidden), so it is the tint
alone.

## When it shows

`keys/jumpHold.ts` installs window listeners (capture phase) from `App.tsx`:

- Meta keydown with no ctrl, alt or shift starts a 250ms timer; when it fires the store's
  `held` turns on.
- Any other keydown (cmd+c, cmd+1, a modifier), a pointer down (cmd+click multi-select), Meta
  keyup, window blur and `visibilitychange` cancel the timer and turn `held` off at once.
- After a chord the numbers wait for cmd to be pressed again: only a new Meta keydown arms
  the timer. A repeat keydown is ignored.
- A pointer move without `metaKey` turns `held` off too: a safety net for a missed Meta keyup
  (another app had the keyboard when cmd was released).
- When the timer fires over an open dialog (`[data-slot=dialog-content][data-state=open]`)
  nothing shows.

One rule decides both the jump and the numbers: `digitsJumpToThreads(ui, doc)`
(`keys/jumpHold.ts`), which `handleKeyDown` asks before it runs cmd+1..9 and which the
numbers follow (`useJumpHintsOn()` is `held` and the rule's store half; the dialog half is
read when the timer fires). A number on screen means the key works; no number means it does
not. cmd+1..9 do not jump, and no number shows, with the palette open (any page; the project
picker takes the digits for its rows), while a thread is being renamed, or with a dialog over
the window. A popover is not a dialog here: the sidebar stays in view, so the numbers show
and the jump works.

As first shipped (#970) the jump still ran in those three cases while the numbers were
hidden; a user asked for the two to agree, so the jump is blocked there too.

## One order

`lib/shellSections.ts` `jumpOrder(rows, rail)` picks the thread rows cmd+1..9 walk from the
rows as drawn; `jumpDigits(order)` numbers the first nine. `shellThreadOrder` (what
`sidebarThreadOrder()`, `jumpTo` and `thread.next/previous` use) and the sidebar's
`useJumpDigits` (from the rows `useShellListRows` already built) both go through
`jumpOrder`. `components/sidebar/jumpHints.test.tsx` checks the drawn numbers against
`sidebarThreadOrder()` in the expanded list and on the rail. The rows are passed a `jump`
prop (a number or null), so a memoised row renders again only when its own number changes.

Footer rows: cmd+1..9 already reached open Working, Snoozed and Archived rows in the
expanded list (and the open thread's row under a collapsed footer), so those are numbered
when they fall in the first nine.

## Rail order fix

The rail draws its rows with `useShellListRows({ expandAll: true })`: Needs you and Active
show every icon even when their headers are collapsed in the expanded list, and the footers
are section icons whose rows are in hover cards. `sidebarThreadOrder()` used the expanded
list's collapsed states, so on the rail cmd+1 could skip a visible Needs you icon, or land on
a Working thread that has no icon. Now while the sidebar is collapsed to the rail the order is
the rail's icons: every Needs you and Active row, no footer row. thread.next/previous share
the order and follow it too.

## Not done

The keyboard help's "Jump to thread 1–9" row is built from the view actions' titles; there
is no obvious place there for "hold cmd", so it was left alone.
