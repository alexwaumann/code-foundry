# A suite that slowness cannot fail (2026-12-20)

Four `make check` at once failed where three did not, though the machine (18 cores, 64 GB)
had the compute. The suite raced, not the machine. A test that fails only when the machine
is slow waits for something with a time instead of the thing itself. This note covers how
those tests are found (`make starve`), what each one raced, and the rules a fix follows.

## How to run the suite starved

`make starve` (scripts/starve-check.sh) runs the whole check, round after round, on a machine
slowed on purpose, and stops at the first red round:

    make starve                                  # three rounds
    STARVE_ROUNDS=5 STARVE_LOGS=/tmp/x make starve

The two phases are slowed to different levels, for a reason:

- **Go** (go-check: vet, staticcheck, contractlint, go test) runs at background priority
  (`taskpolicy -b`). Every process the check starts inherits it: go, the test binaries, git,
  the fake Claude. macOS then gives the check what the machine has left, at most a few cores.
  CPU-bound work took 9.5 times as long on an idle M5 Max, and the Go phase went from about
  two minutes to about twelve. Go's tests wait for events, not for times, so no slowness may
  fail them, and this level is the criterion.
- **The frontend** (frontend-check: typecheck, lint, vitest) runs beside busy loops that leave
  each of its processes about a quarter of a core (`STARVE_LOAD=4`). The script measures the
  factor with a CPU-bound probe (one copy per core) and prints it in the log: 0.8 s alone and
  3.0 s with the loops on an idle machine (3.8x). On a machine that is busy already the probe
  is slower alone too, and the slowdown that counts is against the idle 0.8 s (in a round
  beside other agents' work: 1.5 s alone, 3.4 s with the loops, 4.5x). A UI test's findBy or
  waitFor has a limit (5 s), because that is how such a test finds out that something never
  came, and a real failure must not take minutes to report. So the criterion is a realistic
  load, not background priority's 15x. Since #1365 the worst real case is three checks
  holding 18 + 9 + 6 cores, under 2x the machine; 4x covers it with margin.
- Each phase is sized as if it had the whole machine (no CHECK_CORES), and nothing is
  cached (`GOFLAGS=-count=1`). It takes no check slot. The Go phase slows nobody else; the
  frontend phase's loops slow the machine for its minute or two.
- One starved Go phase per round is the calibration. Three at once, with extra copies of the
  slow packages, was too much: whole packages ran into go test's 10-minute timeout.

To prove a fix, add a delay only for the check (a probe) where the race is: the old test
fails with it, the new one passes, and the probe is then removed. Each commit on this branch
says which probe it used.

## Rules for a fix

The fix waits for the thing it was racing, or controls it: no sleep, retry or skip, and no
longer limit to make a slow test pass (docs/notes/flaky-ci-tests.md). The only limits are
the ones below, each for a stated reason.

1. A test's own wait limit is removed only where the awaited thing is certain to come when
   the code is right. A limit that stands for "nothing happens within X" is a race at any
   length. It is rewritten to wait for a later event that proves the first did not happen,
   or it uses a fake clock.
2. Where a poll sleeps in a loop, the test waits on the event itself (a subscription, a
   channel, the store's own notification) where one exists. A loop stays only where nothing
   can be waited on, and then with a short sleep, ending with `t.Context()`.
3. A product limit the test is not about may be lifted in that test's fixture, with a
   comment saying why. A test about a limit drives it with a fake clock.
4. go test's `-timeout` is the guard for a hang. scripts/go-test.sh sets it to 10 minutes,
   well under the 45-minute step of GitHub's weekly run, so a hang fails with every
   goroutine's stack and not with a cancelled job. One starved check's slowest package took
   about 6 minutes.
   vitest's `testTimeout` and `hookTimeout` are the frontend's: 60 s (vite.config.ts), which
   only a hang reaches, well under the frontend job's 15 minutes; a test sets no limit of its own.
5. findBy, waitFor and vi.waitFor are not hang guards. They wait 5 s (src/test/setup.ts), and
   no test gives one a longer limit. A wait that took longer on a loaded machine was waiting
   for something besides what the test is about: the test controls that instead (the patch
   previews load the lazy patch body in a beforeAll; the 60 MB attach replays wait for the
   controller's state callback to say "live", with no limit of their own).
6. A fault in the app is fixed in the app.

## What each test raced

| Test | What it raced | Now |
| --- | --- | --- |
| ember TestConsolidationKeepsMemory | **app**: onThreads read the threads before taking the lock that guards the epoch, and a stale read took the epoch back | read under the lock |
| checkslot TestFirstComeFirstServed | **app**: a check's ticket was made, then locked; another check counting the queue could find it unlocked in between, take it for a dead check's and remove it | the ticket is opened with O_EXLOCK, locked as it is made |
| daemontest projects/project.unregister | **app**: actions forgot the project's runs when their cleanup heard the event, after the reply | the project API has actions and workspaces let go before it replies |
| daemontest app/search.promote, app/skill.remove | the update tick refreshes the registries 30 s after the daemon starts, inside whichever action runs then | the stories' daemons put the tick off by 24 h |
| thread TestRenderedWatchItemsAcknowledges | the fake Claude streamed the whole turn before WatchItems began | the init gate holds the answer until the watch begins |
| plugin TestSessionEnvironmentPersistsAndWaits | EnvWait (2 s) and the 500 ms settle window | EnvWait lifted in the test; the slow plugin's settle window lifted (Options.EnvSettle); waits for settle or push |
| plugin TestBackendLargeValues and the data plugin's tests | a 5 s poll of "heard"; the manifest's 20 s command limit | "heard" answers once there is more; the fixture's commands have the largest limit |
| thread TestCancelKillsARealWorktreeAdd | 10 s for the smudge filter's pid; 5 s for the process to exit | poll until the test ends; the exit from kqueue (EVFILT_PROC) |
| thread TestCleanupOfARealWorktree | env.ctx's 10 s for every call | calls end with the test |
| thread TestGroupWakeWaitsForTheLastThread and the group wake tests | the 20 ms batch window of the wall clock; a 120 ms "nothing comes" sleep | the manual batch clock; the tests end the window |
| thread TestGitCheckoutFacts | the wake's 3 s limit on its git calls | the test reads the facts without it |
| thread TestFailedMoveStopsItsStart/started_by_a_send | 300 ms, then "still connected" | the test closes the thread for a reason of its own; the first reason wins, so the thread says the test's reason unless the move stopped it first |
| project TestAutoPullPass | a 5 s wait for two fetches every 150 ms, then 100 ms for the pass | the test asks for each fetch and waits for it and its pass to end |
| project TestCompareWorktreeSkipsRedundantLsFilesAndReusesLineMemo and the compare tests | ctx20: 20 s for all of a test's git calls | t.Context() |
| api TestEventsResyncsSourceAfterDrops and the events tests | 5 to 20 s for a whole stream | t.Context() |
| project TestFetchCoalescesWatcherBurst, TestResolveBaseUnchangedSkipsStatusFanout, TestRemoteFeatureRefUpdatesOnlyMatchingWorktree | 100 to 200 ms sleeps for the store's work to end before counting git runs | h.settle: no debounce armed and nothing queued or running |
| terminal TestAttachSnapshotThenLiveOutputHasNoGapOrDuplicate | testCtx's 10 s and the collector's 10 s | both last as long as the test; the collector wakes on its events |
| thread TestStoppedSeenStatuses, TestSubscribeAsksGitHub, TestAttendedAcknowledge and most thread tests | env.waitFor and waitItems gave up after 5 s; the env's 5 s handshake limit | waitFor looks again on each store event until the test ends, waitItems every 5 ms; the env's handshake limit is 10 minutes (a test about it sets its own) |
| thread TestMarkUnread/"a message starts it" | waited for busy after the send; the new process answers its first prompt, so the turn could be over before the wait began (a starved round's 10-minute panic) | subscribed before the send, it waits for the Updated that says busy; waitFor also takes a state from an Updated it hears |
| api TestShotFailureIsLogged | 300 ms for a page that does answer | the answered cases wait for it; the unanswered one keeps 300 ms |
| procscan TestListeningInLive, TestListeningUnderLive, TestInAndStopGroups | lsof's 10 s limit per call, which killed lsof on a starved machine; a 5 s poll for the child's socket; children that lived 30 s; 5 s for a SIGTERM'd sleep to exit | the tests lift the limit (a variable for it); the child prints once it listens and every child lives until the cleanup; the exit is waited for |
| proxyfetch TestDoTimeoutAndCancel | a cancel on a 100 ms timer that could come before the request reached the upstream; 2 s for the handler to see it end; a 2 s bound on the timeout | the cancel comes once the upstream has the request; closing the test server waits for every request it serves to end; the error's "0.1 s" says which timeout ended it |
| action TestRunPortsLive and the port tests (found by reading, not by a round) | waitPorts gave a run 10 s to show its ports, over a real python and real lsof calls | waits for the event until the test ends; a failed probe is skipped by the watch (portFailLimit in a row turn it off), so lsof's limit is not lifted there |
| thread TestFirstPromptClearedOnDelivery | Create reads the thread back after the process started; Claude could have taken the first message by then | the init gate holds the handshake until the test has seen the message pending |
| api TestEventsDropDoesNotReplayStaleEvents | took 300 ms without an event as the stream having caught up; the resync after a drop took longer | after each flood a marker thread is put, and events are applied until it comes as an Updated event (the stream sends a pending resync before any queued event) |
| thread TestWantedReplySurvivesARetriedSetup and every sentUser/waitUserText | env.waitSent gave the fake 5 s to read a line | looks every 5 ms until the test ends |
| thread env helpers: spec, waitSpec, waitSpawns, waitNamerCalled, sentTextsN, waitHits, waitInStack, waitGone, idleHold, waitAgents, waitEvent, waitErr; Shutdown on cleanup and restart (found by reading) | 5 to 10 s each | lookUntil (every 5 ms until the test ends) or their channel until the test ends; Shutdown with no limit |
| plugin TestOldParamNamesRefused | waited for one of two log lines that come in either order (a notification is served apart from a request) | waits for each line |
| plugin env helpers: eventually, wait, waitLog, waitFetches, waitEvent, waitClosed (found by reading) | 3 to 15 s each | lookUntil (every 10 ms until the test ends) or their channel until the test ends |
| shot TestShootPageCheck/"waits the settle time longer" and the broker's tests | an answer 350 ms in had to land inside 200 ms plus a 400 ms settle; real 200 ms to 2 s limits | the broker takes a clock (WithClock, tests): the page checks assert the 600 ms wait, a timeout case ends at once, the others never; one test keeps the real timer, which nothing answers |
| vitest PluginSurface "anchors window dialogs to a click" | findBy's 5 s for the lazy window dialog (WindowPrompt), whose first use imports its module | the custom pages' beforeAll awaits that import; the app's other lazy modules are already loaded first or imported directly by the tests that wait for them |
| vitest FileTab "a patch" | findBy's 5 s for the lazy patch body, whose first use imports and transforms its module | the previews' beforeAll awaits that import; findBy keeps 5 s |
| vitest attach "a snapshot near xterm's limit" | a 10 s vi.waitFor for the phase to go live while xterm parses 60 MB over many frames | waits for the controller's state callback to say "live"; xterm's write callback can't be used, since a write past 50 MB is refused |
| vitest PromptEditorCaret (an unhandled error after every test passed) | tiptap's React editor destroys itself on a 1 ms timer after unmount, which under load fired after the file's jsdom was gone | every file ends with a 1 ms timer set after its last cleanup (src/test/setup.ts), which fires after tiptap's |
| vitest InlineHtml, HtmlPreview (an unhandled error after every test passed) | **app**: hearAWhile hears the window for 2 s after a frame unmounts, then removed its listener through the window, whose methods a test file's teardown takes off the globals (vitest's window is the global object, so keeping a reference to it does not help) | the listener ends with its own AbortSignal (src/components/files/lastWrites.ts) |
| vitest: the xterm 50 MB tests, liveSlots, ProjectSet, CheckoutActions, PullRequestSurface, TerminalInput's paste | the 5 s per-test limit and findBy's 1 s, at 15x | testTimeout 60 s as the hang guard; waits 5 s, at the 4x criterion |

## Gotchas

- The xterm tests and the attach replays write past xterm's 50 MB limit, which is xterm's
  own constant: a smaller input would not prove the same, so they keep their size.
- A wait with no limit of its own turns a missed state into a hang, which go test's timeout
  ends with a dump of stacks but not of state. The thread env's waits say on stderr what
  they still wait for, and what the thread is, after each minute. A state the thread only
  passes through is waited for from before the step that causes it.
- The thread env's shared waits have no limit of their own: waitFor, waitItems, waitSent, and
  the rest through lookUntil (manager_test.go), which says on stderr what it waits for after
  each minute. waitFDs keeps its limit: another parallel test's files can keep its count up
  for ever. Some single tests still poll with a deadline of their own. The starved rounds
  did not trip them; a failure there is the next test to fix, not a reason for a longer
  limit.
- A "nothing changed" check in daemontest (check.go's `quiet`) uses the daemon's
  SettlePageWatches, not a time. A background timer of the daemon's own that fires mid-story
  shows up as an undeclared change of whatever action is running. Put such a timer off in
  the fixture (daemon.go's environment) unless the story is about it.
- `go test` outside make lacks the cgo environment for libghostty. Use a make wrapper that
  includes the Makefile (`include Makefile` with a target that runs `go test $(ARGS)`).
