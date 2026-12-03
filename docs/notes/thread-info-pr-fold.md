# Thread info card: merged and closed pull requests fold

Status: done on branch `fix/thread-info-pr-fold` (one PR, GUI only). Agreed with a user from
mockups rendered in the real app (the card with the layout injected). Replaces the capped
lists of PRs #947 and #953 (docs/notes/thread-info-list-caps.md, kept for the history).

## Why

The caps put two scroll boxes inside the card: the pull requests (five rows) and the open
Previous agents fold (six rows), each fading the edge with more. A user found scrollers
inside the card awkward: a wheel over a box scrolled the box, at its end the gesture went
nowhere until the next one, and a row could sit half under a fade. The card is now the only
thing that scrolls. What made the card long was the pull requests that are done, so those
fold, the way finished agents already did.

## What changed

* **Git group**: branch, git state row, Changes, then the draft and open pull requests in
  full (no cap, no box), then one fold row: `GitMerge` icon in the muted colour, muted label
  "Merged and closed", the count as its meta, a chevron (right closed, down open),
  `aria-expanded`, closed by default, local state (`useState`) like Previous agents. Opened,
  the merged then closed rows follow it as the fold's sub-rows. No fold row without a merged
  or closed pull request; with only those, the fold row alone shows.
* **Split**: `lib/threadInfo.ts` `splitPrRows` filters prRows' output into `active` (draft,
  open) and `finished` (merged, closed). prRows already sorts by state, then project, then
  number, so each half keeps that order and the fold reads merged, then closed.
* **Sub-rows**: a folded pull request is `Row`'s `tall` and `sub` together. Nothing new was
  needed in Row: `tall` sets the padding instead of a height, and `sub` adds `pl-7.5`, which
  puts the state icon where the fold row's text starts, as Previous agents' dots sit under
  its label. The rows keep their two lines, state icon and colour, and ellipsis menu.
* **Previous agents**: its open rows show in full again, directly in the group, as before
  #947.
* **Removed**: `CappedList.tsx`, `SUB_ROW_PX` and `TALL_ROW_PX` in `Row.tsx`, and the
  optional `content` argument of `useEdges` (sidebar/shell/useEdges.ts), back to its pre-#947
  form; the rail's two callers never passed it.

## Not changed

* The pull request order (state, then the cwd's project first, then number) and the git
  group's row order.
* The card's own scrolling and wheel behaviour (a separate PR moves the card out of the
  conversation's scroller).

## Tests

* `lib/threadInfo.test.ts` `splitPrRows`: none, all four states, only draft and open, only
  merged and closed, closed alone.
* `ThreadInfoCard.test.tsx`: the git group's order with the fold after the open row; the
  fold's label, count, chevron and `aria-expanded`; its merged row only while open, indented;
  ws9 with five showing and two folded; no fold with only an open one; only the fold with two
  closed ones; the archive and dashboard cases open the fold before reading the rows.
* `LineageGroup.test.tsx`: the open Previous agents rows are the group's own rows, after the
  fold row, with no `max-height` box.
* `e2e/thread-info.spec.ts`: one short test for what only a browser shows: a folded row's
  icon lines up with the fold row's text (as a Previous agents dot does with its label), and
  no element inside the card scrolls. The SHOTS spec beside it makes the PR's screenshots
  (folded, then both folds open). The archived card SHOTS spec opens the fold first.

## Mock

`POST /__mock/thread-info?scenario=lists` is unchanged: nine linked pull requests (two
drafts, three open, three merged, one closed) and ten finished agents. Its descriptions in
`mock/world.ts`, `mock/server.ts` and the drive-app skill now say it is for the folds.

## Daemon restart

Not needed: GUI only.
