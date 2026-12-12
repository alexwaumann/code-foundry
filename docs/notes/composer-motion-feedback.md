# Feedback in the composer (2026-12-11)

## A reply below the reader

The jump segment of the [composer pill](composer-row-pill.md) says **Reply below**
until this timeline reaches the bottom. Its arrow dips 2 px once over 220 ms.
Each view's `TimelineBridge` holds that state, so more replies coalesce and
reading in another pane leaves this one alone. The hidden measuring copy uses
the same words and an icon-sized box.

A reconnect snapshot can add turn ends that still need deferred folding.
`watchTurnEnds` keeps reporting those ends and separately identifies a live
reply. Only a successful end appended at the tail with nonblank assistant
text in that turn qualifies. Loading the log starts a new baseline. The cue
has no effect on the daemon's seen state or the number of watches.

## Follow-up sends

The existing draft phase locks the editor and sets the accessible busy label
immediately. Staging and sending share one 140 ms delay for the loader. The
arrow stays mounted for a quick send so its 2 px lift can finish in 90 ms.
The next send interrupts it. The existing focus restoration also covers
refusals and leaves focus alone when the reader has moved elsewhere.
Reduce Motion skips both arrow gestures and keeps the loader still.

## Picked references

The finder, citations and typed tag picks mark their insertion transaction
with the atom's position, including any leading space. A ProseMirror node
decoration follows edits until the next pick, deletion, selection or expiry.
Mapping keeps its original timer. Draft text, undo history and sent bubbles
carry no cue. The tag's accent starts at 22% fill and 60% border and settles
to its usual 11% and 34% over 320 ms. Reduce Motion holds the stronger tint
for 300 ms and clears it.

The WebKit mock pass covered a reply while scrolled up, leaving and reopening
the thread, quick and delayed sends, typing after refusal, and reference
picks in both motion settings. Unit tests control the timer boundaries.
