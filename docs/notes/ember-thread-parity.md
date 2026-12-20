# Ember's chat on the thread's turns (2026-12-02)

Follows `ember-3-gui.md` and `ember-reply-fold.md`. Frontend only. PR 1 of 2: the chat's
rows. PR 2 does the dock (the pill row above the composer, the prompt rail).

A user asked for Ember's chat to match the normal thread closely while keeping Ember's
quirks. Ember had its own row builder (`buildEmberRows`: one "Worked for" row per run of
work, the reply as a bare text row) from October, when threads still showed every text.
Threads have since gained final-reply-only turns, the gutter, steer segments, queued
bubbles, live strips and calm running rows; Ember had none of them.

## The renderers stay separate

Ember is experimental and may be removed or reworked, so nothing done for it may touch a
normal thread. The rule this PR kept:

- **No shared thread file changed.** Nothing under `components/thread/`, nor
  `lib/threadTimeline.ts`, `lib/workerRuns.ts`, `lib/peerLines.ts`, `stores/thread.ts`, their
  tests or the thread's e2e specs (`git diff main --stat` lists only Ember's files, the mock,
  `ember.spec.ts` and docs). No new seam, no new export.
- Ember **composes** the thread's existing exports as they are: the builders
  (`buildTurns`, `buildRows`, `workerRuns`, `rowTurns`, `segments`, `turnReply`,
  `foldingTurn`), the list (`TimelineList` with `turns`, `turnOf`, `unfold`, `citable`), the
  row views (`TimelineRowView`), and small parts (`GutterCopy`, `Shimmer`, `useTurnActive`,
  `KeepRowContext`, `TextMarkdownContext`).
- Where a thread piece could not be used without changing it, Ember has its own copy in its
  own files (listed below).

A first attempt moved Ember onto `Timeline` through generic seams (a split `Timeline`, a
header slot, a no-fork flag in a context). It was dropped for this rule: even generic seams
put Ember's needs into the thread's render.

## What moved where

- `lib/ember.ts` `buildEmberRows(items, opts)`: `buildTurns` then `buildRows` (with Show
  work's fold default, `deferred`, `working`, `strips`), then Ember's quirks, then
  `workerRuns` given no workers (other threads' lines only, never a card), then the restart
  lines. Returns the rows, each row's turn (`turnOf`, for the gutter's hover; a restart line
  is its turn's) and each header's items (`stretches`, for its summary).
- `components/ember/EmberTimeline.tsx`: `TimelineList` with Ember's rows; the thread's
  `TimelineRowView` for every row but three of Ember's own:
  - `EmberHeaderRow`: rows.tsx `HeaderRow` + `TurnHead`, mirrored (live "Working · 3 steps ·
    12s" with the working circle and shimmer; "Worked for", "Interrupted after", "Failed
    after"; "Worked for" / "Continued for" over a split turn's stretches), plus Ember's
    summary of the work after the words, truncated.
  - `EmberGutterRow`: rows.tsx `GutterRow`, mirrored, without Fork from here and without the
    worker-run steps toggle (Ember's rows never have worker runs).
  - `RestartRowView`: unchanged.
- Gone: the old `buildEmberRows` body, `replyTexts`, `WorkRow`, `WORK_ROW_HEIGHT`, `workMs`,
  `runMs`, `runEndMs`, `turnEndAfter`, `WorkRowView`, `LiveElapsed`, `useWakeIds`, and their
  tests. `clearWorkRowChoices` became `clearFoldChoices` (stores/ember.ts).

Copied from thread files (not exported there), kept small:

- `useTurnStart` (without the setup's end: Ember has no setup), `spanText`, `stepsLabel`,
  `Parts`, `replyText`: rows.tsx;
- `unfoldTurnOf` and the row estimates: Timeline.tsx;
- `staysFolded`: the negation of threadTimeline.ts `foldsAway`, for the quiet-turn rule.

## The quirk layer (`lib/ember.ts`)

- **Wakes.** A user message whose sender is a wake (`from` "w:…") has no row: no wake note,
  no steer row mid-turn. The turn it opened has no opening row; its header's summary names
  what woke it (`workSummary` over the header's stretch, the wake included: "wake from
  Notes, closed 1 task"). No worker card: `workerRuns` is given no workers and the wakes are
  gone before it runs.
- **Quiet wake turns.** A finished turn only wakes opened whose fold leaves nothing but the
  "[nothing new]" marker (`quiet` text) shows nothing at all: header, work and gutter go.
  If it was the latest turn, the last gutter left shows at rest (as `workerRuns` does). A
  quiet text in a shown wake turn (beside a page, say) is dropped too.
- **Restart cuts.** `restartCuts` as before. The line goes above the cut turn's gutter; a cut
  turn with nothing to fold loses its header, so the line stands in its place.
- **Show work.** `emberFold(choice, showWork)`: the user's fold choice, else open while Show
  work is on, else the thread's default. Toggling it clears the thread's turn fold choices
  (`clearFoldChoices`), so every turn follows it again.
- **Spacing.** A turn a wake opened has no message row, so `TimelineList` gives the gutter
  before its header no `data-turn-end`. `EmberGutterRow` wraps itself in an element with
  `data-turn-end` there (the same CSS), from `breaks` (gutters with a header next).

Kept as they were: the task pointer lines (`TextMarkdownContext`), `EmberPathPlace`,
`EmberBody`'s header, empty state, cite layer and find bar. Find and Go to source now open
the turn's fold, as a thread's do.

## Decisions

- Ember's chat now streams a running turn's text, as a thread's (it did not before).
- A wake turn whose reply is only the marker shows nothing, even when it ran tools (the old
  chat showed a work row then). "Left nothing for the user" is read as the thread's fold:
  nothing but the marker stays.
- The restart line sits above the cut turn's gutter; the header stays when it folds work
  ("Interrupted after 2m · read 5 files").
- Messages from other threads keep the thread's rows (a From row, or a bubble for a worker's
  message); only wakes lose theirs. Other threads' lines (`peerLines`) show as a thread's.
- The old work row's end time (right-aligned) is gone: the gutter says when the turn ended,
  at rest on the latest turn and on hover on older ones, as a thread's.
- Copy reply moved from the reply's top right (`CopyAnswer`) to the gutter, as a thread's.
  `CopyAnswer` and the text node's `answer` field stay in the thread files unused: removing
  them changes thread tests (`threadTimeline.test.ts` asserts `answer: ""`), which this PR
  may not. A follow-up may drop them.
- No prompt rail and no composer bridge yet (PR 2), so the live header's elapsed time is not
  told to a composer row. (Done in PR 2, below.)

## Mock and tests

- `mock/emberChat.ts`: a steered turn (3b; the steer read 1m 30s in, so the turn splits),
  and `scriptEmberLive`: a running turn (a Bash call running) with a message queued behind
  it. `POST /__mock/ember?enabled=true&live=true` adds Ember connected and busy with it;
  without `live` the mock is as before plus the steered turn.
- `lib/ember.test.ts`: a table over `buildEmberRows` (a thread's turn, wake turns, a worker's
  wake with no card, quiet wake turns and the gutter at rest, a page in a quiet turn, a live
  wake turn, a wake mid-turn, a steer split, Show work and the user's fold, restart cuts with
  and without work, the live header), the restart line's turn, and the stretches.
- `EmberTimeline.test.tsx`: the header with its summary, the reply only, Copy reply in the
  gutter and no Fork, opening the work; wake turns without notes and the space before
  them; the live header; the restart line; find opening the turn.
- `e2e/ember.spec.ts`: the virtualized chat's headers opening, Show work, and citing a
  folded text with Go to source opening its turn.

## Gotchas

- oxlint's `no-unnecessary-condition` narrows a `let` assigned inside a `forEach` callback
  to its initial value; a `for … of` loop keeps the assignment visible.
- `POST /__mock/thread/status?status=busy` alone does not make Ember's turn live: the
  thread must be connected and its log end in an open turn (hence `live=true`).

## PR 2: the dock and what sits around the list

`EmberBody` now has what `ThreadBody` has around its list, with no shared thread file changed
(`git diff origin/main --stat` lists Ember's files, `test/emberBoard.ts`, `ember.spec.ts` and
docs):

- **The row above the composer.** `EmberBody` makes a `TimelineBridge` (`useTimelineBridge`)
  and hands it to `EmberTimeline` (on to `TimelineList`, which then draws no chip of its own)
  and to the thread's `ComposerRow`, unchanged. Working shows the live turn's time, Waiting on
  opens its panel (without Stop waiting, which the daemon refuses here: `app-gui-fixes.md`), Jump to
  bottom shows away from the bottom. Ember is never
  snoozed, so the snooze segment never shows; there is no Ember code for it.
- **The live `since`.** `EmberTimeline` tells the bridge the live header's message as
  `Timeline` does (`liveSince`, a layout effect, "" on unmount). A turn a wake opened has the
  wake as its `since`, so the pill counts from the wake, as the header does.
- **No agents strip.** The pill's Waiting segment lists background subagents (and the
  workers Ember subscribes to). `AgentsStrip` and its tests stay in the thread files, now
  unused outside tests.
- **The prompt rail.** The thread's `PromptRail`, unchanged, as `TimelineList`'s `overlay`
  (the callback copied from `Timeline`). It ticks the `user` rows: what the user wrote and
  messages from other threads (a From row). A wake has no row in Ember's chat, so no tick; a
  wake turn reads under the prompt before it. `EmberRow[]` is passed as `TimelineRow[]`
  (`railRows`): the rail reads only `user` rows and indices, and a restart line is never one.
- **The ask strip.** `useAskStrip` as `ThreadBody` uses it: in a shell pane too short for
  the full ask, the composer docks it as one line.
- **Clipping.** The body is `overflow-hidden`, as `ThreadBody`'s, so a dock taller than a
  narrow pane cannot cover Ember's header.
- Not taken: the thread header, the thread info card and overlay (`--ti-inset` stays at its
  0 default), the setup row.

### Decisions

- Ember's Waiting segment will often show: Ember subscribes to the workers it starts, so
  "Waiting on 3 threads" sits beside Working through most of its turns. It is what the
  thread shows for the same state; the header's board summary says much the same in other
  words.
- The rail's tick in view stays on the prompt above while a wake turn is read: wake turns
  are no prompts.

### Mirror checklist (dock)

Added to the checklist in `ember-reply-fold.md`: a change to `ThreadBody`'s dock or what it
does around the list (`ComposerRow`'s props, the bridge, `useAskStrip`, the body's clip), or
to `Timeline`'s rail overlay or `since`, has a copy in `EmberBody` / `EmberTimeline`.

### Tests

- `EmberPane.test.tsx`: the row above the composer in the dock, no agents strip with
  background agents, the bridge shared by the chat and the row (Jump to bottom runs the
  list's jump), Working while Ember works and no snooze segment, the clipped body.
- `EmberTimeline.test.tsx`: the list gets the bridge and the overlay; the bridge gets the
  live header's message (a wake's too), "" after the turn ends and on unmount.
- `e2e/ember.spec.ts` on the mock's live Ember: the pill's time equals the live header's,
  Jump to bottom after a wheel up brings the live header back; the rail's five ticks, a tick
  bringing its prompt into view. `shots:` tests (SHOTS=<dir>) make the PR's screenshots.

### Gotchas

- `test/emberBoard.ts` `putEmberThread` left `savedAtMs`, `snoozedUntilMs` and
  `backgroundShells` undefined; the pill read `savedAtMs !== null` as "Saved for later" and
  the waiting hooks mapped `backgroundShells`. The fixture now has them as the daemon sends
  them (null, null, []).
