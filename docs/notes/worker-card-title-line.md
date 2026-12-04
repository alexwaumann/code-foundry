# Worker card title line: words only, ends on the lines' edge

2026-12-04. A user reported two things about the worker card's title line ("Working with 3
threads"):

1. The title showed the spinning working circle, in the same column as each working line's
   circle, so two working threads read as three.
2. The title's time ended 18px left of the lines' times: the live card kept an empty 12px
   place (plus the 6px gap) for the pinned line's chevron, so pinning moved nothing.

Agreed from sketches drawn with the real styles (sketch 3):

* **The title line, every state**: no status circle, no leading icon; the words only ("Working
  with" / "Worked with", unchanged) from the left padding. It is a tinted band.
* **The live card in the flow**: always open, no chevron, not a button. Its time ends on the
  lines' right edge (the same edge as each line's `.tm`). No reserved chevron place.
* **The live card's pinned line** (WorkerPin): still opens the lines. The chevron is at the far
  right, after the time, its right edge on the lines' edge; right while folded, down while
  open. The time moves left by the chevron's width at the moment the line pins. The user
  accepted that; it replaces the old rule that pinning moves nothing (rows still never move,
  and the line itself does not jump: the hand-off walk in `worker-card.spec.ts` is unchanged).
* **A frozen card** (earlier turn): folded by default, still a fold toggle. Its chevron moves
  from the far left to the far right, in the pinned line's spot, right/down the same way.
* The lines are unchanged (a working line keeps its circle, the others their dot).

## Decisions

* **`CardHead({ row, open })`**: `open` given means the line is a toggle and gets the chevron
  after the time; left out (the live card in the flow, the pinned line before it pins) there
  is none. The old `pinned` prop, the `.pc` place, the `.mk` circle in `.wh` and the `.up`
  rotation rules are gone.
* **The chevron swaps icons** (`ChevronRight` / `ChevronDown`), the convention of the app's
  other folds (`LineageNote`, `PromptDiff`, `PrOverview`, settings rows). The frozen card's
  chevron used to rotate 90deg with a 0.12s transition; it is now instant, like the others
  (frequent actions have no animation).
* **The band is `--t-table-head`**, the thread's markdown table header tint
  (`color-mix(in oklab, var(--cf-text) 5%, transparent)`, the sketch's value), so it follows
  the theme in dark and light. It is the title's `background-color`; a toggle's hover is
  `--t-hover` layered over it as a `background-image`, so hovering does not drop the band.
  The pinned line is opaque (`.wcard.wpin { background: var(--cf-surface) }`) and its title
  carries the same band, so it reads exactly as the in-flow card's.

## Departures from the sketch

None in intent. The frozen card's time reads the time the turn froze (the mock's clock), not
the sketch's fixed "12:02 AM".

## Tests

* `WorkerCard.test.tsx`: the title line's parts in order (`ttl`, `rt`, and the chevron by
  icon): the live card (working and not) has no circle and no chevron; a frozen card has
  `chevron-right` folded and `chevron-down` open, with its Show/Hide label; the pinned line
  has none in the flow, `chevron-right` pinned and `chevron-down` opened.
* e2e `worker-card.spec.ts`: one geometry test, the title line's last thing ending on the
  lines' times' right edge (the live card's time; the pinned line's and an opened frozen
  card's chevron, with the time left of it). `SHOTS=<dir>` also writes close-ups of the five
  states, dark and light (`title-*.png`), which run against main for the before shots.
