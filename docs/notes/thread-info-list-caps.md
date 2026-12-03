# Thread info card: capped pull request and Previous agents lists

**Superseded** by docs/notes/thread-info-pr-fold.md: the caps below are gone. A user found
scroll boxes inside the card awkward, so the card is the only scroller again; merged and
closed pull requests fold under a "Merged and closed" row, and Previous agents opens in full.
`CappedList`, `SUB_ROW_PX`/`TALL_ROW_PX` and `useEdges`'s `content` argument were removed.
The git group order and the pull request sort below still hold. The rest is history.

Status: done on branch `feat/thread-info-pr-list` (one PR, GUI only). Agreed with a user
from mockups rendered in the real app (the card with the layout injected).

## What changed

* **Git group order**: branch, git state row (Push, Pull, Rebase onto, Diverged,
  Conflicts, an operation), Changes, then the pull requests. The first three say what the
  checkout is doing now; the pull requests pile up over a long thread, so they go last.
* **Pull request order** (`lib/threadInfo.ts` `prRows`): state first (draft, open,
  merged; `STATE_ORDER`), then the project (the cwd's first, then the set's order, then
  repositories no member has: the existing `rank`), then number, newest first. Before,
  the project came first and draft and open tied. A pull request closed without a merge is shown too, last, with the closed icon in the error colour and the word "closed" (a follow-up: the links keep closed ones, and a user wanted the whole list; before, the card dropped them).
* **Pull request cap**: the rows sit in a scroll box at most five two-line rows tall
  (5 x 42px = 210px).
* **Previous agents cap**: the live rows (working, needs you) and the Previous agents row
  always show in full. Only the open fold's rows are capped, six sub-rows tall
  (6 x 26px = 156px). `LineageGroup` and `RunLineageGroup` share `LineageRows`, so both
  have it.
* No "show more", no count, no heading. No unlink (decided against).

## The shared box: `components/threadinfo/CappedList.tsx`

* `rows` x `rowPx` is the box's `max-height`. The cap is a height, not a count: a pull
  request naming its project (a third line, in a thread of several projects) is taller, so
  fewer whole rows show. `SUB_ROW_PX` and `TALL_ROW_PX` in `Row.tsx` are the heights Row's
  classes draw (`h-6.5`; `py-1` around an 18px text-caption line and a 16px
  text-caption-sm line). They are plain figures beside Row (oxlint's
  only-export-components allows a primitive constant, not an object or a sum); the e2e
  test checks both against the drawn rows, so a change to one without the other fails
  there.
* The fade reuses the rail's helpers: `useEdges` (`sidebar/shell/useEdges.ts`, scroll
  event plus ResizeObserver) and `edgeMask` (`sidebar/rail/railLook.ts`, 20px). The bottom
  fades while more is below, the top while more is above, both in the middle; a list that
  fits has no mask at all. `data-fade-top` / `data-fade-bottom` say which.
* `useEdges` gained an optional third argument, `content`: an element inside the scroller
  whose size it also observes. The rail passes a content height it knows from its
  virtualizer; the card's lists are plain rows, so the box's own ResizeObserver would miss
  rows arriving after the box reached its cap (the box's size no longer changes). The rail
  and the panel rows pass nothing and behave as before.
* No scrollbar, as the rail's groups: the fade says there is more.
* `scroll-py-5` (20px scroll padding): a row that Tab or a programmatic focus brings into
  view clears the faded edge. WebKit's focus scroll centres a row that is out of view,
  which is fine in a box five rows tall.

## The wheel

No JS forwarding and no `overscroll-behavior`. The card is inside the timeline's scroller
(`pinnedLayer`, docs/notes/thread-info-wheel-native.md); a wheel over a capped list
scrolls the list, and at its end the browser chains to the card's aside and the
conversation as it does over any other part of the card. macOS latches a gesture to the
scroller it began in, so a gesture that starts in the list and reaches its end continues
in the conversation only on the next gesture. That is the same as the tall card itself
and is accepted.

## Gotchas

* A rendered `data-fade-*` attribute reads `"true"`: the hook's booleans go straight to
  the attribute (`top || undefined`), as on the rail.
* `e2e/thread-info.spec.ts` "a card taller than the pane scrolls itself" opened ws9 at
  1300x600 and wheeled at the card's middle. With seven pull requests capped the card is
  shorter, and its middle is now the pull requests' own scroller, which takes the wheel.
  The test now uses a 480px window and wheels over the place group at the card's top.
* Sub-rows (the fold's rows) are 26px, not 28: six of them make 156px.

## Mock

`POST /__mock/thread-info?scenario=lists`: `single` plus six more linked pull requests
(two drafts, three open, three merged in all) and seven more finished subagent runs (ten
under Previous agents with the finished child and the scripted failed run;
`mock/agents.ts` `finishedRuns`). `single` is unchanged.

## Tests

* `lib/threadInfo.test.ts`: the order table (one project, several projects with the cwd
  first, another cwd, another set order; drafts, open, merged in each).
* `ThreadInfoCard.test.tsx`: the git group's row order and the pull requests inside
  `ti-pr-list`; ws9's order by state then project.
* `LineageGroup.test.tsx`: the open fold's rows inside `ti-previous-list` (156px), the
  live rows and the fold's own row outside it, no list while folded.
* `e2e/thread-info.spec.ts` "capped lists": nine 42px rows in a 210px box with
  `scrollHeight` 378, the closed one last, the bottom fading; Tab to the sixth row scrolls it into the box and
  the top fades; a wheel to the end leaves only the top faded; ten 26px previous rows in a
  156px box. The SHOTS spec beside it makes the PR's screenshots.

## Daemon restart

Not needed: GUI only.
