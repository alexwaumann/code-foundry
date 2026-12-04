# Worker card under the turn's header, and its pinned title line

A user found the worker card ("Working with N threads", `worker-card.md`) missing when they
expected it: while the turn that started the workers still ran, and at the start of the next
turn. It only appeared once the user's turn had ended, below that turn's reply. The agreed
design (thread-sidebar-toggles sketch 2 section 4 "Proposed", except its frame 2; sketch 3
part 1 for the placement and part 2 option A for the pinned line) moves the card under the
turn's header and keeps the live card's title in sight once replies pile up under it.

## Part 1: where the card sits

* **The first thing under the user's turn's header** ("Working · …" while it runs, "Worked
  for …", "Interrupted after …" or "Failed after …" once it ended). Never above the header,
  never below the reply. `workerRuns` puts it right after the anchoring turn's first header
  row (`cardPlace`); the rest of the turn's rows follow it.
* **First turn**: the card appears the moment the first worker exists (its lines come from the
  threads store, so the row is there as soon as the worker is), and the turn's work below it
  moves down; each further worker adds a line. The card's key is the turn's (`w:<turn>`), so
  it updates in place and nothing above it moves.
* **Turn end**: the live header becomes "Worked for" in place (same key) and the turn folds
  below the card, so the card does not move.
* **Later turns**: the card is there as soon as the turn has its header, with the workers that
  carry over (unchanged rule: still running, or did something since the message).
* **A turn with no header yet** (the user's message waiting in Claude Code's queue, or Claude
  not started on it): no card until the header comes, or the header would come in above the
  card and push it down. An older turn that never got a header (stopped before Claude started
  it) has the card under its messages.
* **Steered turns**: under the turn's *first* header, the one at the top of the turn. A steer
  splits the turn into stretches ("Worked for", then "Continued for" per stretch,
  `steer-segments.md`); putting the card under the last stretch's header would move it every
  time a steer is read, and the card would no longer be "where the turn starts". So it stays
  under the first header, the steer bubbles and later stretches below it. A user steer does
  not freeze the card (only a new turn does), so it keeps updating there.
* **Folded turns show the card**: it is its own row between the header and the turn's work, so
  the fold (which hides work rows) never hides it.
* **Peer lines** (other lead threads, `other-thread-lines.md`): those the user's turn started
  go directly under the card, also while the turn runs (they used to wait for the turn's end,
  as the card did). With no card in the run they keep their old place (after the turn, once it
  ended): Ember's chat uses the same pass and has no worker card.
* **Unchanged**: one card per run, the stacked replies, freezing and folding at the user's next
  message, per-turn frozen cards, titles, lines, times, tones, From rows, `[nothing new]`,
  the gutter's steps toggle, and a thread with no workers getting the very same array back.
* `rowTurns`: a card or peer line under a header belongs to that turn (hovering it shows the
  turn's gutter; the turn's rows after it stay the turn's). After a gutter they still belong to
  none. Timeline's turn spacing goes above a card or peer line only after a turn's end (a
  gutter), not between a header and its card.

## Part 2: the pinned title line

* **What pins**: only the current card while any line is live (`lib/workerPin.ts pinnable`).
  A frozen card never pins; when nothing runs the card reads "Worked with" and the line goes
  away.
* **How it is drawn**: the list draws it, not the card's row (the virtualizer drops a row far
  off screen). `TimelineList` takes `stick`: a node drawn first in the rows' column, inside an
  absolutely positioned track from the card's measured top (`measurements(v)[i].start` plus
  `--wcard-top`, the card's top margin) to the list's end, with the rows' insets. In the track
  the line is `position: sticky; top: var(--wpin-top)`. In the flow it lies exactly over the
  card's own title line (same box: the card's border, the 30px title, its own bottom border on
  the card's first line's top border), and the card's own title is `visibility: hidden`
  (`PinnedCardContext`), so the title shows once and nothing in the list moves. When the card
  scrolls above, the browser holds the line at the edge and the card's lines go under it; back
  up, they slide out and the line lets go where the card's title is.
* **Why native sticky and not a position set from scroll events**: WebKit scrolls on its
  compositor and delivers the scroll event a frame later. A line placed from JavaScript would
  lag a frame at both hand-offs: the title clipped for a frame going down, two titles for a
  frame going up. With sticky inside a track placed from the virtualizer's measurements, the
  position is never computed in JavaScript, so there is no lag; the track only moves when the
  rows above the card are re-measured, which moves the card by the same amount in the same
  render.
* **What JavaScript decides** (`pinState`, on scroll, resize and each render): whether it is
  pinned (the line's top below the track's: the chevron shows and it becomes a button) and
  its bottom corners' radius: square while the card's lines go on under it, round once they
  have all gone under, and in between as the last line's rounded bottom slides under it, so
  the outline never jumps. These are looks only; a frame of lag there is invisible.
* **The title line's contents** (corrected 2026-12-04, `worker-card-title-line.md`): the
  title and the elapsed time and, pinned, a chevron at the end, on the lines' right edge. No
  working circle (it read as one more working thread) and no empty chevron place in the flow:
  the time moves left for the chevron when the line pins.
* **Opened**: a click on the pinned line shows the card's lines under it, over the thread (the
  same `WorkerLineRow`s; one opens its thread). A second click, Escape (focus back on the
  line), a pointer down elsewhere, a wheel or touch scroll over the list, a line's click, or
  the card coming back into view fold them; scrolls the list makes itself (following new rows
  at the bottom) do not. Hand-rolled rather than a Radix popover: the lines are the card's own
  continuation inside the sticky box, and a portal would leave the thread's CSS scope.
* **Overlays at the top**: the thread header (and its linked row) is outside the scroll area,
  above it. The find bar and the thread info card are the list's pinned layer (z-index 10);
  the track is z-index 5, under them. While the find bar is open the line sticks under it
  (`--wpin-top`, set by ThreadPane next to `--ti-find`: the bar's 46px plus 12px, where the
  info card also moves to). Held there, what scrolled under the line would show again in the
  band above it; an opaque skirt above the line covers that band, and the track clips at the
  card's title, so the skirt never hides the rows above the card (the turn's header and the
  message scroll out the top as usual).
* **The gap above it (2026-12-03)**: a user asked that the pinned line not touch the thread's
  top edge. It rests 8px below it (sketch 4 "Proposed"), the same gap as between the composer
  row's pill and the composer card (`composer-row-pill.md`, "8px, not 4"). One token,
  `--float-gap` on `.cf-thread`, is read by both: the composer row's height (`1.75rem` pill plus
  the gap, in `thread.css` rather than `h-9`) and `--wpin-top`'s default. The gap is solid:
  the skirt that already covered the band under the find bar covers it, so text scrolling up
  goes under the line and does not show again above it. With the find bar open `--wpin-top` is
  unchanged (`0.75rem + --ti-find-open`, 58px): the bar's bottom is at 50px, so the line was
  already 8px below it, level with the info card's first section. The hand-off is the same
  native sticky; it now happens when the card's title reaches 8px below the edge, and
  `pinState` needed nothing (it compares where the line is drawn with where the flow has the
  title, whatever the offset). With the line held away from the edge, a letter scrolling under
  it peeked through the corners outside its rounded top (the skirt is a rectangle above the
  line's outline): `::after` fills those corners with the surface, outside the outline only,
  and takes no pointer, since it lies over the title's top 10px and the band's `::before`
  must not swallow clicks on the button (the walk's title check caught a first try that made
  `::before` reach into the line).
* **Only at the top**: the card can only be above the viewport (turns grow downward and replies
  pile up under it). Below the viewport the line is below too, at the card's place.

## Departures from the sketches

* Sketch 3 part 1 draws the live card's title without the working circle; here the circle was
  there whenever the card was "Working", and the live card kept an empty 12px place for the
  pinned line's chevron so the time never moved when the line pinned. Both were undone on
  2026-12-04 (`worker-card-title-line.md`).
* Sketch 3 part 2 draws the pinned line as a separate floating card with a margin and a shadow.
  Here it is the card's own top, at the card's width, with no shadow at rest (a shadow
  appearing at the hand-off would read as a second element); the opened lines have a shadow.
* With the find bar open the line sits under the bar, not at the very top.
* Sketch 4 draws the gap's band as plain; here it is the thread's surface too, and the corners
  outside the line's rounded top are filled as well (the sketch's line has nothing under it).

## Mock and tests

* Mock (`mock/workerCard.ts`): `POST /__mock/workers?state=running` (the user's first turn
  runs, no worker yet; each `POST /__mock/workers/step` starts W1, W2, W3 in that turn, the
  fourth ends it), `next-turn` (as live, then the user's next message running with W3 carried
  over), `long` (as live, then 24 turns W3's questions started, each with a reply; a step adds
  one more at the bottom).
* `lib/workerRuns.test.ts`: rewritten for the placement (the user's running turn, first-turn
  appearance and growth with stable keys, turn end without moving, the fold, a report
  mid-turn, steers, runs stacking, the next turn with its carried card and the header-less
  wait, frozen cards per turn, the creator, rowTurns). `lib/peerLines.test.ts`: lines under
  the card, also while the turn runs. `lib/workerPin.test.ts`: `pinState` table,
  `pinnable`, `pinIndex`. `WorkerCard.test.tsx`: the title's parts (no circle; the chevron only on a toggle), the
  title left empty under the pinned line, the pinned line in the flow, pinned and opened, a
  line opening its thread, and every way the lines fold (WorkerPin with a stubbed layout).
* e2e `worker-card.spec.ts`: the hand-off walk (`walk`): a long thread scrolled 37px at a time
  from the card in view to the bottom and back, then a pixel at a time across the hand-off,
  checking at each step one visible title line that is what is under its own middle, the line
  moving no more than the scroll did, pinned exactly when the card's title is above the edge
  (and otherwise lying on the card's own title, same left and width), no row of the list
  moving, the line resting 8px below the top edge (below the find bar while it is open), and,
  pinned, every pixel of that gap below the card's title being the line's skirt, not a row. Run at the default size, a 480px pane, with the thread info card open, full screen,
  and with the find bar open (the line below it). A reply landing while pinned and following
  the bottom: the line's top the same in every frame. The opened lines on top of the rows and a
  wheel folding them. The first turn's card appearing under the running header, growing and
  staying put through the turn's end; the next turn's card under Working.

## Gotchas

* The virtualizer's offsets for rows far away are estimates: a test that computes where the
  card will be from far off must look again once it has scrolled near it (`walk`).
* A list that follows the bottom snaps back on a scroll nobody asked for: the walk scrolls up
  with the wheel once first, so its own `scrollTop` steps are kept.
* `sticky` works inside the absolutely positioned track because no ancestor between it and the
  scroller clips or scrolls; the track clips with `clip-path` (top only), which does not make
  a scroll container. The pinned line itself does not clip (`overflow: visible`), or its skirt
  would be cut; the title and the lines round their own corners.
