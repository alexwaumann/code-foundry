# Fuzz fixes: navigation (Back/Forward, Go to Thread)

Two findings of a fuzz pass, one pull request, frontend only.

## Back and Forward under Panes and Single (`stores/focusHistory.ts`)

- A removed thread's entry was opened again with `thread.open`, which failed with an error
  toast and left the index on the dead entry. `liveEntry` now takes an `exists` predicate
  (default: everything exists, so pure callers are unchanged) and gives null for a thread to
  open again that does not exist. Only the reopen branch asks: a removed thread whose tab is
  still in the layout is still that tab. `threadExistsNow` reads the threads store; before it
  has loaded nothing counts as gone (as `selection-history.md`).
- `useCanStepFocus` follows existence through one string selector (the history's threads the
  store no longer lists, joined), so the top bar's buttons re-render when that set changes and
  not on every thread update.
- A thread opened again by Back/Forward opens as the preview tab when `previewOnOpen` says a
  click would (archived, snoozed, saved, a child). Archived threads are not skipped: they still
  exist, and a previewed archived thread must stay reachable by Back.
- `sameEntry` required the same space even for the same thread. An archived thread lives in no
  space and opens again in the current one, so Back to an entry recorded in another space pushed
  a new entry and dropped Forward. Two entries of one thread are now the same place in any space;
  the test of that case failed before the change.
- Not done: pruning entries when a thread is removed, restoring the index when an open fails,
  awaiting the layout revision inside `stepFocus`. A thread removed in the daemon but not yet
  out of the store can still give one toast (one event wide).

## Go to Thread digits (`lib/gotoThread.ts`)

- Bare digits match names too (and places), ranked: an exact linked pull request 6, then names
  5/4/3/2, then a pull request prefix or a place 1. `#123` keeps the old pull-requests-only
  behaviour (2/1, no highlight). `threadScore` (`lib/tagCandidates.ts`) is unchanged.
- `gotoMatch` is the one highlight rule both the list and the row's `Name` use, so they cannot
  drift. It gives no highlight only for `#` followed by digits; a text query such as `#x` is
  highlighted as before.
