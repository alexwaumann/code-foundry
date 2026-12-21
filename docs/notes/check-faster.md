# A faster check

`make check` on the Mac Studio (18 cores), nothing cached (`GOFLAGS=-count=1 CHECK_ALL=1`, as the
sweep runs it), went from 199–243 s to 124 s alone, with the same tests, the same race detector
and the same phases. Three checks at once, what agents usually run, end a little sooner: the
slowest of the three in 380–390 s against 393–399 s, the fastest in 265 s against 300 s. This
note says where the time went, what changed and what each change gave.

All measurements ran in worktrees of my own (`~/cf-live-scratch/check-harness/wt-1..3`) through the
check slots (the lock was on: three checks at once each took a slot, as agents' do). Each recipe
line was timed by a make `SHELL` wrapper; three at once is
`at-once.sh`: three uncached checks started together, the load average sampled every 5 s.

## Where the time went (main, 6990ccb83, alone)

| Part | Time | |
|---|---|---|
| go-lint (gofmt, vet, staticcheck, contractlint, pluginsdk) | 2 s | build cache warm |
| mockgen-check | 0.2 s | |
| go-test.sh | 127 s | 6.8 of 18 cores busy on average (user 410 s, sys 348 s) |
| pagelib-check, bundled plugins, typecheck, lint, e2e:list | 9 s | |
| vitest, 18 workers | 61 s | 15.3 cores busy (user 728 s, sys 212 s); jsdom set up 752 times, 27% of its time |
| **check** | **199–243 s** | the phases one after the other |

Inside go-test.sh the long pole was `internal/store/project`: 270 tests, none parallel, 169 s
alone, split in three groups of 67, 84 and 101 s. Then `internal/store/gh` (64 s, not split),
`gitops` (42 s), `daemontest` (41 s), `command` (39 s). Building and linking every test binary
with nothing run takes 9–10 s.

## What changed, and what each gave

| Step | One check alone | Three at once: slowest / fastest | Peak load |
|---|---|---|---|
| main | 199, 243, 228 s | 393–399 / 299–303 s (one round 495 s) | 49–82 |
| 1. the frontend beside the Go tests | 145, 145, 145 s | 384–387 / 240–262 s | 78–84 |
| 2. groups follow the cores, gh split | 142, 138, 138 s | 386–399 / 259–267 s | 71–95 |
| 4. DOM-free tests under node | 134, 135 s | | |
| frontend on two thirds of the cores, and the races below | 124, 124 s | 380–390 / 264–266 s (the first round after a new head 507 / 367 s) | 57–99 |

1. **The frontend's tests run beside the Go tests** (`scripts/check-side.sh`), once go-lint,
   mockgen-check and pagelib-check have passed: mockgen writes frontend sources, and the page
   library's rebuild writes `internal/pagelib/dist`, which the Go build embeds. That rebuild is what
   kept them apart in 2026-11 (check-speed.md), together with six vitest tests that failed for lack
   of CPU; the suite has since been made to pass on a machine four times slower (slow-suite.md).
   The frontend's output is kept and printed after the Go tests', so nothing interleaves.
   A check with less than half the machine (the third of three at once, 6 cores) runs the two one
   after the other as before: side by side, its frontend had 3 workers on a machine already full,
   and the slowest check of each round got about 8 s slower (398–411 s against 393–399 s).
2. **The split follows the cores both ways.** The group count stopped at its 12-core value, so a
   check alone ran `internal/store/project` in 3 groups; it now gets 6 on 18 cores, and gh 3.
   go-test.sh went from 140 s to 96 s beside the frontend. More groups give less each time: the
   project groups take 48–71 s, not the 28 s a sixth of 169 s would be (sys time grows with them),
   and 8 project groups plus splits of gitops, daemontest and command gave 79 s against 82 s.
   On the 3-core GitHub runner every count is still 1: the weekly run is unchanged.
3. **Dealing tests by measured duration** was left out: after step 2 the Go tests were no longer
   the longer of the two.
4. **DOM-free vitest files run under node.** jsdom costs a file about a third of a second of CPU.
   The candidates were the `.test.ts` files with no DOM word in them (296); each was run under
   node with every global that jsdom adds and node lacks, plus `navigator` and the storages,
   replaced by a recorder. 116 passed and touched none, and now start with
   `// @vitest-environment node` (27 already did). Those 116 took 82 s of CPU under jsdom and 42 s
   under node. The other 180 touched `window` (56), `localStorage` (23), `Node`, `DOMTokenList`,
   `document` or `Element`, or did not load under node, and stay on jsdom.
5. **Two thirds of the cores for the frontend.** After step 4 the Go tests took 96 s and vitest,
   on 9 workers, 120 s. On 12 workers vitest takes 110 s and the Go tests 99 s.

Not done, because each checks less or checks differently, and so is the user's decision:
vitest's `isolate: false` (vitest says about 70 s faster: one worker reused across files, so a
file's module state reaches the next), and t.Parallel in `internal/store/project` (its tests share
git fixtures; out of this PR by the lead's choice).

## The races the rounds found

Every three-at-once round must pass, so each red one was a race to find, not a round to re-run.

- **TestCompactRefusals/mid-turn** (2 of 6 rounds of step 1): the thread is busy once the prompt is
  written, which can be before the fake Claude reads it; the prompt then counted as a line the
  refused compact sent. The test now waits for the prompt to reach Claude. A probe (the fake
  reading the prompt 300 ms late, the test looking 1 s after) fails the old test and passes the new.
- **TestActions/app/terminal.reset** (1 of 6 rounds of step 2), a race in the app: the shell reaper
  and reset's close remove the same exited shell at once, and the one that lost returned while
  the winner had yet to take the terminal off the list and publish the removal, so reset answered
  before the watching pages heard. The actor now does both, as one bus commit, before it stops.
  A 300 ms delay between the two made TestActions fail 3 of 3 before and pass 3 of 3 after;
  `TestRemoveAnnouncedBeforeEitherReturns` fails 27 of 200 runs on the old code.
- **TestReviewWriteDuplicatesInFlight** (gh), a data race in the fake: it read its `delay`
  outside its lock while the test set it during a poll call. A slow poll call and a late setting
  show the race on the old fake and none on the new.
- **TestReviewerCandidatesCacheAndFallback** (gh) took the last call of any kind for the search's
  variables, and the store's first poll can come after the search. It takes the search's own
  last call; the test waiting 200 ms before it looks fails the old test and passes the new.
- **diffModels "knows a long file…"** (vitest): `update` reads for 50 ms of wall time and leaves
  the rest for later; the test expected all three files read at once. It now holds the clock still;
  a clock moving 30 ms per look fails the old test and passes the new.
- **TestPageReads/thread.list/tree** (1 of 6 rounds on main) and **TestBranchOperationPayloads**
  (1 of 6 rounds of the whole change), a race in the app: "the page changed before this action
  reached it". A page's `activate` read whether its plugin ran before it took the page's lock.
  Two activates could cross: the first read "not running" just before the plugin's frontend
  started, the second (the start's `pluginChanged`) opened the page live, and the first then took
  the lock and marked that live page "plugin down", which refuses every call. A diagnostic left in
  for the rounds caught that state (open, one watcher, phase plugin down, same binding). `activate`
  now reads under the page's lock, as `pluginChanged` does. A delay between its reads and its
  decision fails TestPageReads/thread.list every time on the old code and passes it on the new.
- **TestSharedPreferences** (1 of 6 rounds of the whole change), the same message from the test:
  after a reinstall, the install is running before the surface hub hears of it, so a new watcher of
  a page still watched is first shown the old install's page, which the hub then replaces. The
  test waits for the page the new install binds. A 150 ms delay at the start of `pluginChanged`
  fails it 3 of 3 before and passes it 3 of 3 after.
- **TestSurfaceNotRespondingAndPluginDown**, found under that same delay, not in a round: it waited
  for "plugin down" after a kill, which a hub slower than the 20 ms restart rightly skips (it
  reads the state it gets to, and the plugin runs again). The restart's wait is an option now
  (`RestartAfter`, `time.After` by default), and the test holds the restart until the page has
  shown the plugin down. The delay times the old test out and passes the new 3 of 3.
- **TestSetPullRequestDraftCallerLeaves** (gh, 1 of 6 rounds once the races above were fixed): the store's first
  poll is due from the start and runs when the worker's queue is empty. A test slow to queue its
  next job after the write let the poll in between; it listed the pull request with the write's
  later updatedAt and rightly marked the patched detail for a new read. The test, and
  TestMergePullRequestCallerLeaves which had the same race, wait for the first poll, as the
  other tests of a patch's freshness do. The test pausing 200 ms before its next job fails both
  every time before and passes them after.
- **TestPullRequestActions/pr.review** (1 of 6 rounds once that one was fixed), a race in the app: a
  review leaves the pending reviewers from GitHub's answer in memory, so the page's read of them
  needs no request and the reply waits for it. A poll right after the write lists the pull
  request with the write's own updatedAt, counts its detail as moved, and threw those reviewers
  away; the page's read then went to GitHub, which an action's reply does not wait for. The
  reviewers a write left now keep its answer's updatedAt, and a poll reads them again only if it
  tells of a later one. The poll made immediate and the reviewers read 100 ms late fail pr.review
  and the review requests every time before and pass them after; 96 runs of the story side by
  side, which failed 1 of 48 before, pass.
- **TestPullRequestActions/project.add** (round 1 of `make starve` on the head above): the story
  counted the branch's pull request as a change that project.add brings later. The page's read of
  the branch has it polled within 500 ms, project or not; slowed down, that poll came before the
  action and there was nothing left to change. The story waits for it before the action. With
  the poll made immediate the old story failed every time and the new one passes.
- **TestDebouncerCancel** (project, round 2 of `make starve` once that was fixed): it slept 80 ms of
  real time and expected a 30 ms timer to have fired; slowed down, the timer's goroutine had not
  run. It runs on synctest's clock, as TestDebouncerCoalesces beside it already did. A timer
  goroutine that works 400M iterations before it calls back fails the old test every time and
  passes the new.
- **TestWakeLimit** (thread, round 1 of `make starve` once that was fixed, a ten-minute hang): the
  fake Claude replays one turn of its capture per message and ignores the rest. The parent ran on
  a one-turn capture and gets two wakes; the second joined the first turn when it came during it,
  but slowed down it came after, was a turn of its own, and the parent stayed busy, so the
  wake-limit status never showed. The parent replays the capture three times over. Waiting for
  the first wake's turn to end before the second hangs the old test every time and passes the new.
- **TestPushBurstPolls** (gh, round 1 of `make starve` once that was fixed): it played the worker on
  a fake clock that also ran with real time, and a push's poll is spaced from the end of the last
  one; slowed down, a poll took over half a second and the next came a second late. It uses
  stepClock, which only the test moves. A poll answer that takes 600 ms fails the old test and
  passes the new.
- **InlineHtml "leaves Escape to the page's find bar"** (1 of 6 rounds of step 2): the find bar was
  not shown in time (37 ms into the test). Not reproduced in 12 runs beside CPU hogs, with probes
  on React's passive effects, a native iframe load in jsdom and the file stamp poll, and not
  seen again in the 30 rounds of three since. The page's find is offered only once the frame's
  `cf:here` for its latest ping has come under the same frame key; a change of that key or a
  second load between the test's load event and its message would leave it out. Left open.

- **TestPullRequestActions/pr.review.request** (round 1 of `make starve` once TestPushBurstPolls was
  fixed; 1 of 96 runs of the story side by side at background priority), a race in the app that
  this branch leaves open: the reply showed the reviewers from before the request, though the store
  had already kept the new ones in memory. When the action resolved, the page's feed of them had a
  read under way that waited for GitHub, begun before the write, so it could only bring the old
  value. `SettlePageWatches` lets go of any feed whose read waits for the network
  (`page_settle.go`, `settled`), even one that cannot carry the change; the next read, from memory,
  came after the reply. It predates this branch and is in code it does not touch. Fixed after it:
  the next read now overtakes such a read (`settle-stale-read.md`).

Six rounds of three at once ran on the head before the last four test fixes (all six green). The
starved rounds (`make starve`, four a set) found the last four fixed above one set at a time;
each set after a fix ran on the new head. The last set stopped at the open race just above, which
the lead waived for this pull request alone.

## CI

The weekly clean-machine run on GitHub (macos, 3 cores) gates nothing. Its step times, in s
(setup-go-ghostty / make go-test / post), runs 1351–1364: 393/806/233, 340/454/1, 322/539/243,
281/810/195, 255/749/247, 424/623/275, 269/1519 (cancelled at the 60-minute job limit, no log),
308/1203/274, 361/1522/283; go-lint 44–460 s, frontend-check 381–662 s. Run 1365 failed in
setup-go-ghostty after 52 minutes, before any test (issue #1366). None of this PR's changes
reach it: on 3 cores every split is one group, and CI calls the targets one by one, not
`make check`. go-test.sh printing every job's log only at the end is why a cancelled step shows
nothing; printing each as it ends is a candidate for its own change.
