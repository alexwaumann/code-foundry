# Flaky CI tests (2026-11-11)

Three tests failed in one CI run (Actions run 42999906822, on a PR that changed only skill
text and a note) and passed on rerun. In all three the race was in the test, not in the
code under test, so this change touches only the three tests. Each fix makes the test wait
for, or control, the thing it was racing; no timeout was raised, no sleep added, and no
assertion loosened.

## HtmlPreview "posts the theme to the frame on load and on every theme change" (vitest)

CI: `expected "Mock" to be called 3 times, but got 4 times`.

Cause: `findByTestId` resolves as soon as the frame is in the DOM. The grant resolves
outside `act` (waitFor turns the act environment off while it polls), so React commits the
frame but runs that commit's passive effects in a later scheduler task. One of those
effects is HtmlFrame's `subscribeThemeSlots`, which calls back right away and posts the
theme once to the new frame. When the effects had not run by the time the test installed
its `postMessage` spy, they ran inside `fireEvent.load` (the `setVisibleKey` update there
flushes pending effects first). That mount post was the fourth call. Stack traces taken
from failing runs show the extra call coming from `subscribeThemeSlots` inside HtmlFrame's
effect, after `onLoad`.

The mount post is harmless in the app (it reaches the blank frame before its page loads),
so the component is unchanged.

Fix: rerender once after the frame appears and before spying. React runs a commit's
pending effects before it starts the next update, so the mount has settled when the spy
goes on. The exact count of 3 stays: once the mount has settled, the posts are exactly
load, the slot change and the preference change, and an extra post per change would be a
real regression.

Verified: 24 copies of the test, each run 100 times, in parallel on 12 cores (so 24
workers competing). Before: 35 of 2,400 failed. After: 0 of 7,200 with the default forks
pool and 0 of 2,400 with `--pool=threads`.

## TestSurfaceFloodThrottleLifts (internal/store/plugin)

CI: `surf: waiting for the flood issue; last: state=running err=""` after 26 s, in a
package run that took 307 s.

Cause: the host's clock in the test was `time.Now()` plus a skew that the test moves one
second after each act. The flood rule (`countLocked`) counts a window as a flooding second
only when it had more than 50 views and the next view comes less than 2 s after the window
started. Each act sends 100 views, one round trip each. Under `-race` on a busy machine one
act took more than a second of real time, so with the 1 s skew the next window began over
2 s after the last one started. The flooding-second count reset and the throttle never
started. The rule is right for a real clock; only the test's mix of real and skewed time
was wrong.

Fix: the clock is a fixed base plus the skew, so it moves only when the test moves it.
Nothing else in the test needs real time to pass on this clock: the other readers of
`Options.Now` are rate limiters, log and row timestamps, and kept-version ages.

Verified, `-race` binary, 12 processes at once: before, 48 of 48 runs failed at
`GOMAXPROCS=1`; after, 0 of 48 at `GOMAXPROCS=1` (single runs took up to 28 s, slower than
the CI failure) and 0 of 156 at `GOMAXPROCS=2`. A run takes 5 to 28 s under `-race`
(1,100 view round trips), so the count is lower than for the other two tests.

## TestPollCacheRestart (internal/store/gh)

CI: `cached branch = {... PullRequests:[] FetchedAt:0001-01-01 ...}` after 0.12 s.

Cause: the test waited for "a poll row with a time" as a sign that the poll's cache writes
were done, since a poll writes its poll row last. But there are two polls: `Track`'s
poll, and the one `BranchPullRequests` asks for once the branch is watched. The first one
can write a poll row before the branch is watched. The second sets the branch in memory
(which the test's first wait sees) before it writes the branch's cache row. So both waits
could pass while the branch row was still unwritten, and the second store, opened on the
same database, found no row for the branch. With logging added to failing runs, every
failure had a cached poll row older than the branch's fetch and no branch row.

Not a store bug: within a poll the cache trails memory by design, and a restart that lands
mid-poll recovers. A branch missing from the cache goes into the next poll soon
(`BranchPullRequests`, activity.go). The race needs the poll goroutine and the test to run
in parallel, so it never failed at `GOMAXPROCS=1`, which is also why it failed fast
(0.12 s) and not only on slow runners.

Fix: wait for the branch's cache row (one pull request, a fetch time) and a poll row at
least as new as it. Only the end of the poll that wrote that branch row, or a later poll,
writes such a poll row, so every row the restart reads is there.

Verified, `-race`: before, 9 of 300 and 11 of 400 failed in single runs; under load
(8 processes plus the plugin flood test running) 38 of 1,600 failed at `GOMAXPROCS=4` and
0 of 1,600 at `GOMAXPROCS=1`. After: 0 of 1,000 in a single run, and 0 of 1,600 at each of
`GOMAXPROCS=4` and `GOMAXPROCS=1` under the same load.

# Round 2 (2026-11-11)

Five more failures from CI runs in the week before, each of which passed on rerun. Two
were races in the product (gh, dictation) and one was a race in a test (thread). Two were
already fixed on main (project, the thread package's timeout), and one was a pull
request's own bug (the CLI tests). Stress runs used the `-race` test binary
(`go test -race -c`) with 24 processes at once on 12 cores, at the default GOMAXPROCS
and at 2 and 1.

## TestEventStateAfterFailedDetailReopen, TestCachedPullRequestAfterTheWatchEnded (internal/store/gh)

CI: `WARNING: DATA RACE`, a read in `WatchPullRequests` (pr_watch.go:74) against a write
in `setWatch` from the poll's `resolveWatchedHeads`.

Cause, in the store: `WatchPullRequests` makes `next` the store's `prWatches` under
`s.mu`, unlocks, and then logs `len(next)`. From the unlock on, `next` is the store's map,
and the poll goroutine writes it under `s.mu` (`setWatch` records a looked-up head). The
log line's read had no lock. It is harmless in effect (a debug count), but it is a data
race in the daemon, not only in the tests. It needs the poll to run in parallel with the
caller, so it never failed at `GOMAXPROCS=1`.

Fix: the count is read before the unlock.

Verified, both tests per run: before, 9 of 2,000 failed at `GOMAXPROCS=2` (each the same
race report), 0 of 2,000 at 1 and 0 of 400 at the default. After: 0 of 2,000 at each of
the default, 2 and 1.

## TestMemoryRefreshOnResume (internal/store/thread)

CI, two ways: `changed, started on send: the item's memory note = ""` (and the same for
`cleared`), and `timed out waiting for the next message of that process: the hash` with
the thread busy.

Two races, both in the test.

- The note. A message that starts a stopped thread is written as an item before the
  handshake, and gets its memory note only after it went to Claude
  (`proj.w.change` in sendMessage, after `conn.Send`). The test waited for the fake to
  receive the text, then read the item at once, so it could see the item before the
  note was written.
- The hash. The fake replays the next turn of its capture for every message, and
  text-table has one turn (the part after its result is only a `command_lifecycle`
  line). "three" is the second message of one process, so its turn never ends. The test
  passed only because `turnOver` read the status of the previous turn: the status is
  published after a 10 ms debounce, and a test that polled within it went on. When the
  test goroutine was late (a busy runner), the thread was busy for good. The restart in
  the next case then interrupted the turn that never ended (the fake's stdin log shows
  the `interrupt`).

Fix: the fake replays text-table twice in one file, so a process answers two messages.
Each case waits for the turn that read its message to be over
(`HandledThrough >= the item's ordinal`, as `TestHandledThroughPublished` does, beside
`turnOver` and the hash) before it reads the item's note. sendMessage writes the note
before it records the hash, so a hash that changed means the note is there; where the
hash does not change, the note is never written. The fork's wait at the end does the
same.

Verified: before, 2 of 240 failed (the note) at the default and 6 of 240 (the hash) at
`GOMAXPROCS=1`, 0 of 240 at 2. After: 0 of 480 at each of the default, 2 and 1.

The package's 10 minute timeout on 2026-11-05 (run 42106823986) was the
`TestMoveHoldsTheIdleStop` deadlock fixed by 5cd5baa23 that day: the run's branch did not
have that commit, and the dump shows the test asleep holding `m.mu` at the old line 730
while the run loop waits for `m.mu` in `startNaming`. On main it held: 0 of 240 at each of
the default, 2 and 1.

## TestCompareRunsNoSubmoduleFsmonitor (internal/store/project)

CI: `the submodule's core.fsmonitor ran: ran ran`.

Already fixed on main by 9d0083a78, which merged after both failing runs. The old canary
logged any git run in the submodule, so the store's own background `git status` could trip
it; the script now answers only to `GIT_NO_LAZY_FETCH`, which only a guarded comparison
command sets. Verified: the test as it was before that commit failed 66 of 900 with the
CI message (10/300 at the default, 29/300 at 2, 27/300 at 1); on main, 0 of 900.

## The CLI e2e tests at 60 s (cmd/code-foundry)

CI (run 42953317317, on a pull request's branch): `TestCLICapabilities`,
`TestCLIAgainstDaemon`, `TestCLINotifyReachesWatcher`, `TestCLIMemory`, `TestCLISettings`
and `TestCLIConfirm`, each `daemon did not become ready` after 60 s.

The branch's own bug, nothing on main: each also logs `daemon.Run: db: migrations
0059_plugin_dev_watch.sql and 0059_thread_turn_started.sql share version 59`, and every
other test that opens a database failed in the same run (internal/api, internal/client,
internal/command) with the same error. The branch had added a migration with the number
main had taken meanwhile, and it was renumbered to 0060 before it merged. Nothing
changed for these.

## TestDownloadSources (internal/store/dictation)

CI: the package hit the 10 minute timeout on main (run 41919048925). The dump: the test's
cleanup in `Store.Close`, waiting in `wg.Wait`, and one `Store.watch` goroutine ranging
over an engine's events that never ended.

Cause, in the store: `Close` detached the engine under `s.mu`, let go of it, and only then
cancelled `s.ctx`. A `reconcile` in `Launch` (which runs without `s.mu`) that got its
engine back in that gap took `s.mu`, saw the context still live, attached the engine and
started its `watch`. Nobody closed that engine, so `wg.Wait` waited forever. In the
daemon it would hang shutdown the same way when dictation was being turned on as it
stopped. TestDownloadSources hits it because a download that lands turns dictation on
(`Options.Enable`, whose test double calls `ConfigChanged` in a goroutine), so the store
starts an engine just as the case's cleanup closes it.

Fix: `Close` cancels `s.ctx` before it takes `s.mu`. reconcile checks `s.ctx` under
`s.mu` after `Launch`, so either it sees the cancel and closes the engine itself, or it
attached the engine before Close's lock and the detach takes it.

Verified. With one run per process and 8 processes at once: before, 2 of 3,000 hung
(both in `Close` with a `watch` left, at the default GOMAXPROCS; 0 of 1,000 at each of 2
and 1); after, 0 of 3,000. With more runs per process the hang is easier to hit: before,
61 of 1,200 processes hung (50 runs each with 24 processes at once, and 10 runs each with
12 at once); after, 0 of 600 processes (10 runs each with 12 at once) hung. Those faster
runs also failed in both builds with `connect: can't assign requested address`: thousands
of loopback connections a second used up the ephemeral ports. That comes from the stress
rate, not the test, and it was gone at one run per process (at most about 2,300
connections in TIME_WAIT).

The flaky tests in internal/store/plugin that CI hit from 2026-11-05 to 2026-11-11 are in
`docs/notes/flaky-plugin-tests.md`.

# Round 3: the shell branch (2026-11-13)

Seventeen tests from the shell build, in `docs/notes/shell-24b-flakes.md` with their before and
after rates. What they add to the rounds above:

- **A real time window in a test is a race with the machine.** The wake batch tests settled three
  children inside a 100 ms window; a busy machine took longer between two settles. Give the code
  under test a clock the test moves (`Options.batchClock` beside `Options.Now`), as round 1 did for
  the plugin flood.
- **Wait for what the next step reads, not for something near it.** Busy is set before Claude's
  handshake, connected after; a row's step runs after the projects fake starts; a fake's stdin log
  trails the store's write; a snapshot runs ahead of its bus event. Each test waited for the near
  thing and read the far one.
- **A fake that replays a capture can replay too much.** A resumed fake process starts the capture
  over and re-asked a withdrawn request under the same id. Give the fake the next process's
  answer (`CF_FAKE_CLAUDE_RESUME_FIXTURE`) rather than racing the replay.
- **"Which one failed" is not "the first failed".** Steps that run side by side can fail together;
  check the one the case is about.
- **Speed limits become counts.** A wall-clock bound in a test (250 ms, 5 s) measures the
  machine. Count the work that would blow up if the code regressed: allocations per node,
  characters read per character.
- **A vitest timeout does not stop the body.** Vitest fails the test and runs the next, while the
  old body keeps going against module-level fakes and with `act` scopes open, and the next tests
  fail to find their elements. One slow test under load failed dozens after it. Make the next
  test wait for the old body (`src/test/isolate.ts`), and make the slow one cheap; a tight
  `--testTimeout` shows whether a file cascades.
- **Some flakes are the app's.** Two of these were: a new space's composer took the keyboard
  from its name field when its focus frame came second, and one fs event delivery could be split
  into two files events. Fix those in the app and say so.

- **A library's timer outlives the file.** sonner removes a dismissed toast 200 ms later, on a
  timer of its own. A test that dismissed its toasts and unmounted left that timer running; when
  it fired after the file's jsdom was gone, React threw "window is not defined" as an unhandled
  error, which fails the run with every test passing (`src/lib/notify.test.tsx`, the sweep at
  5d0a3af9c). Wait for what the timer does (the toasts leaving the document) before unmounting.

- **A helper's own step can lose to the failure it is there to show.** `plugintest.Start` sent
  the wake re-arm after `initialized`; a plugin whose Init fails at once ends Serve and closes
  the connection, and on the runner the re-arm sometimes came second and failed the test with
  "re-arm wakes: connection closed" (`TestServeInitErrorEndsServe`, the sweep at 4da2b53b2; not
  reproduced locally in 3000 runs). Init reports before the connection can close, so the helper
  now reads that report when the re-arm fails and returns as it does for a failed Init.

# Round 4: three sweep failures on main (2026-11-20)

Three Go tests failed in post-merge sweeps on main within one night, each on a commit that did not
touch it. One was a test's fake, one a test helper, and one a race in the product (the settings
store's Close, through fsnotify). Stress runs used the `-race` test binary with 12 to 36 processes
at once on 12 cores.

## TestLookupPullRequestRefuses (internal/store/gh)

CI (runs 44493930150 and 44669332917, attempt 1): a nil pointer panic in `fakeRunner.GraphQL`
(store_test.go:48) on the store's worker goroutine, called from `runPoll`. The panic was off the
test's goroutine, so the log names no test.

Cause, in the test: it started a store with `&fakeRunner{}` and no handler, because the refusals
it checks never reach GitHub. But `New` makes the first poll due at once, so `Run` polls as soon
as it starts. Usually the test's cleanup cancelled the store first; when the worker got there
first, the fake called its nil handler. The only other `startStore` users install a handler first.

Fix: the fake serves an empty `fakeGitHub`, so the poll gets an answer.

Verified: before, 17 of 24 processes (500 runs each, so at least 17 of 12,000 runs) panicked with
the sweep's stack. After, 0 of 24 processes (12,000 runs).

## TestThemeSaveCardFailureWarns (internal/command)

CI (run 44669332917, attempt 2): the assertions passed, then `TempDir RemoveAll cleanup:
readdirnames .../001/themes: fdopendir themes: bad file descriptor`.

Cause, in the product: the settings store's fsnotify watcher (kqueue on macOS) watches the
directory that holds the settings file, which is the test's home and holds `themes`. In fsnotify
v1.10.1 (the latest release), `Watcher.Close` closes every watch's fd itself (#740). The reader
goroutine can be dropping the watch of a renamed or removed file at that moment: it has looked the
watch up and closes its fd too, after Close closed it. That second close can come after Close
returned, by which time the number can be a file someone else opened. `theme.save --apply` saves the settings
file (a rename into the watched directory) just before the test ends, so the store's Close in
the cleanup could race the reader. The late close hit the fd `RemoveAll` had just opened on
`themes`, between its dup and `fdopendir`. In the daemon the store closes only at shutdown, but
the same late close can land on any fd opened in that window.

Fix: `settings.Store.Close` waits for fsnotify's reader to end. It drains `Events` until it
closes, which the reader does as it exits, after its last close of a watch. The fd can still be
closed twice inside Close, but now nothing the caller opens after Close can be hit. A real fix
belongs in fsnotify (Close and the reader's remove need one lock). memory, usertheme and the
thread transcript tail also use fsnotify watchers and close them the same way. No failure in their
tests points to them yet, and they are left as they are.

Verified. The test itself did not fail locally (0 of 7,200 runs with 24 processes at once): the
window is a few instructions. Two probes show the mechanism:

- A raw fsnotify watcher on a directory, three renames, Close, then 32 fds opened and checked once
  the reader ended: 4 fds were closed under the caller in 22,000 rounds (11 processes of 2,000 at
  once). The twelfth process hung inside `Close` itself, in `close(2)` of a watch fd, which is
  kqueue's own problem and not chased here.
- Through `settings.Store` (Open, three Updates, Close, 32 fds opened, checked 20 ms later),
  built against a copy of fsnotify with a 20 ms sleep in the reader's `remove` before its
  `unix.Close` (only for the probe): before the fix, 764 of 1,000 rounds had an fd closed after
  `Close` returned; after, 0 of 12,000 (12 processes at once). Without the sleep, 0 of 12,000
  before and after.

`TestCloseWaitsForTheWatcher` (close_test.go) checks that `Events` is closed when Close returns:
0 of 300 runs fail with the fix, and 14 of 50 failed without it. Both theme card tests after the fix:
0 of 3,600 runs each (24 processes at once).

## TestMoveLiveIntoWorkspace (internal/store/thread)

CI (runs 44630990935 and 44690663310, attempt 1): `WARNING: DATA RACE`, a write of `st.proc`
in `respawn` (effort.go) against a read in `runner.pid` from the test helper `env.pid`, and
`restart cwd = .../home, want .../repo`.

Cause, in the test: two races in the same place.

- `env.pid` read `rec.run.pid()`, which reads `st.proc` without `connMu`. In the product only the
  run goroutine calls `runner.pid` (onTick, onShellTask), and that goroutine is the one that
  replaces `st.proc` in a restart. Off the goroutine, `Manager.claudePID` reads it under
  `connMu`. The helper was the only reader that broke that rule, so the product has no race.
- The test waited for the restart's argv (`waitArgv` reads the latest spawn record), then for
  `StateConnected`, then read the spawn record of the thread's current process. The fake writes
  its spawn record as it starts, which can be before `respawn` stores the new process, and the
  thread is connected throughout. So the test could read the old process's record, whose cwd is
  home.

Fix: `env.pid` reads `st.proc` under `connMu`, as `claudePID` does. The test waits with
`env.waitSpec` until the thread's current process is the restart (its argv has the new member as
`--add-dir`) and checks that process's cwd.

Verified: with no change, 0 of 480 runs (24 processes at once) and 0 of 720 at `GOMAXPROCS=1`
failed. The window is between `claudestream.Start` returning and `connMu.Lock`. With a 50 ms sleep
put there (only for the check), the old test failed 40 of 40 with the sweep's message and race
stacks. The fixed test failed 0 of 240 runs with the sleep (12 processes) and 0 of 480 without it
(24 processes).

## TestPassUpPermissionRestart: the withdrawal's wording raced the shutdown

`internal/store/thread`, seen in three of five local `make check` runs (2026-12-03): the
passed-up permission item was cancelled, but as "withdrawn: the worker no longer asks it", not
"the app restarted".

Not the test: `Manager.Shutdown` sets `m.closed`, stops the runners and only then cancels
`m.ctx`. Stopping the worker settles its permission request, and two paths then withdrew the
lead's item with their own wording instead of leaving it for the next load:

- `PassUp`'s last step ("the worker's prompt may have been answered between the look and the
  registration") was still running when the test restarted: it saw the request gone and
  withdrew the pass-up as "the worker no longer asks it". This is the one the test hit.
- `requestSettled`'s goroutine skipped the withdrawal only when `m.ctx` was already cancelled;
  run before the cancel it withdrew the item as "answered or withdrawn".

So after a restart a user could read any of three lines on the lead's prompt.

Fix: both paths return when `m.closed` is set (read after the request is seen gone, so a
request that went because of the shutdown always finds it set). `PassUp` returns `ErrClosed`.
The test is unchanged except that its failure prints the item's state and message.

Verified: before, 4 failures in 24 processes at once running the test 40 times each; after, 0
in the same setup running every `TestPassUpPermission*` test. With a 100 ms sleep before
`m.cancel()` (only for the check) the `requestSettled` path failed 2 of 10 runs before and 0
of 10 after.

# Round 5: TestMarkUnread (2026-12-04)

`internal/store/thread`, the sweep at 7cf28b03a (run 47329600470, issue #995, green on
re-run): `TestMarkUnread/running,_viewed_and_focused,_away:_held;_its_view_comes_back,_the_user_too:_still_held`
failed with `finished: idle "at prompt", want finished`. The case came with #988 (O3: a mark on
the focused thread survives its view coming back). Two races, one in the product and one in
the test.

- **The focus after the mark (product).** `FocusChanged` signals the runner on `focusSig`;
  `MarkUnread` is a runner command on `cmds`. With the runner busy as both arrived (a tick, a
  transcript poll), its `select` picked at random and could take the mark first. The focus
  then ended a hold it was older than and the open view saw the thread at once. Both focused
  cases hit it. A user could too: focus a thread and mark it while its runner is busy, and the
  mark is gone. Fix: `onMarkUnread` takes a waiting focus signal before it marks, as it already
  reads the viewer count for a viewer signal that has not been handled.
  `TestMarkUnreadAfterAPendingFocus` holds the runner's goroutine in a verb's `reuse` while the
  focus is given and makes the mark there. It fails every time without the fix.
- **The drop and the rise read as one (test).** The `unwatch` step waited for the manager's
  viewer count to drop, not for the runner to read it. `viewSig` holds one signal, so a `watch`
  right after could come before the runner looked, and the runner saw 1 then 1: no new view,
  the hold kept, and "its view comes back: seen" timed out. Seen once in 180 runs after the
  first fix. The step now also waits for the runner's own count to drop (read on its goroutine
  through a verb's `reuse`). In the app a view coming back that fast while the runner is busy
  keeps the hold until the next look; that errs toward keeping the mark and is left as it is.

Verified (`-race` binary, 12 processes at once at GOMAXPROCS default, 2 and 1, load 20 to 29):
before, 37 of 120 runs of `TestMarkUnread` failed with the sweep's message. After, 0 of 264
(120 of the table, then 144 of every `TestMarkUnread*` test). `TestMarkUnreadAfterAPendingFocus`:
20 of 20 failed without the fix, 0 of 20 with it.

## TestLayoutGlueCatchesUpAfterDroppedEvents (internal/daemon)

The sweep after #1171 reported “the glue never started the fresh shell.”
The fake shell could start before the test returned from opening the
thread. Its nonblocking send on an unbuffered channel then discarded the
only signal. The test timed out while the glue ran past the point where
the event buffers were meant to fill.

Seed the remembered shell and free tabs before the glue subscribes so
setup needs no settling sleep. The shell now waits for the test to
receive its signal, then waits until the test has published the burst.
Cancellation releases either wait if the test exits early. The five-second
deadline and assertions on terminal cleanup and space membership remain.

A temporary test overlay made the receiver wait for the shell callback to
start. With one scheduler thread the old version reproduced the timeout.
The fix passed 100 runs with that ordering and 300 ordinary runs across
one, four and twelve scheduler threads, all with the race detector.

## TestActions/app/skill.setup (internal/daemon/daemontest), 2026-12-20

CI: `Later has skill.installed: it did not change`, and the same of `skill.registries` (sweep run
50620259492). Two `make check` runs of unrelated branches failed on it the same day.

Cause: the test took the setup for over once its terminal said `exited`. The daemon hears of that
exit on the bus and only then writes the skill's record and reads the skills again
(`internal/daemon/skill_setup_exits.go`, `Store.SetupExited`), so on a busy machine the page was
compared before either resource had changed.

Fix: it also waits until `skill.installed` shows the skill without `needsSetup`, which is the
record. Both resources change in that one reload.

Verified with the record held back by 700 ms: before, 3 of 3 runs failed with the same two lines;
after, 0 of 3, and 0 of 6 without the delay.

## TestRenderedWritePermissionEndToEnd (internal/store/thread), 2026-12-20

CI: `stdin = [map[request:map[subtype:initialize] ...]]` (sweep run 50625290172).

Cause: the test read what the fake Claude had been sent once the thread was connected, and wanted
two messages. The prompt goes out just after the handshake, so a slow machine had only the first.

Fix: wait for the prompt, as the next line already did, and then look at what came first.

## InlineHtml "leaves Escape to the page's find bar, which closes first" (vitest), 2026-12-22

`make check`: `expected false to be true` at `presentPageFind("open")`, twice on unrelated branches.

Cause: in the code, not the test. After each `load` the frame posts `cf:ping` with a number, and
only the answer with that number makes its document searchable. HtmlFrame set the number back to 0
for a new frame in a passive effect. As in the first entry here, `findByTestId` can resolve before
the frame's passive effects ran: the test's `load` then made the ping number 1, the pending reset
put it back to 0, and the answer to ping 1 was ignored. In the app, a page that loads while the
window is busy could go the same way: find would not open on it until its next load.

Fix: the reset is a layout effect, in the commit that puts the frame in the DOM, so no `load` comes
before it. The test is unchanged. `HtmlFrame.find.test.tsx` has the order on purpose: a `load`
from a parent's layout effect, which comes before any passive effect.

Verified with a probe that held the thread for 5 ms after `findByTestId` resolved, before React's
next task: before, 20 of 20 runs failed; after, 0 of 20. The new test fails on the old code.

## TestDevWatchBuildFails/timeout (internal/store/plugin), 2026-12-22

Sweep: `watch: build failed: timed out after 300ms` from the rig's setup (sweep of 0b09ea749).

Cause: the case gave every build 300 ms of wall clock, the rig's own `true` build included, and a
`$SHELL -lc` on a loaded machine took longer. The case's own build raced it too: `echo slow` had to
be logged before the timer fired.

Fix: the build's timer is a seam (`devWatchState.buildTimer`, as `ticker` is), and the rig's never
fires unless the test sends on it. The timeout case sends once the log has `build slow`.

Verified with a shell that sleeps 500 ms before it starts: before, the case failed as in the sweep;
after, it passed.

## diffFind.test.ts (gui/frontend/src/pagelib/code), 2026-12-22

Sweep: p.txt's lines missing from the find's texts (sweep of 0b09ea749).

Cause: the test took `DiffModels.update`'s entries, but `update` reads at once only what fits in
50 ms of `performance.now()`; the rest waits for `read()`. Under load the last file was not read.

Fix: the test calls `read()` and takes `get()`, so every file is read whatever the clock does.

Verified with a `performance.now` that steps 30 ms a call: before, all three cases failed; after, all
passed.

## PluginSurface "anchors window dialogs to a click" (vitest), 2026-12-22

Sweep: call 8 was never answered, the last post was still the answer to 7 (sweep of 9d50d7a9a).
The test took 6.9 s there, about 1 s when idle.

Cause: `NativePage` gives a document up 4 s after its mount unless WebKit's own `ready` packet
came. The tests' `receive` sent only the page's `cf:view:ready`, so any test that took longer
lost its document midway, and what it sent then reached nobody. Two more limits were in reach:
the app's ping, 3 s after the page is ready, could be the "last post" in place of an answer, and
what a click allows ends 2 s after an action.

Fix: `receive` sends WebKit's `ready` before the page's, as the native view does, for every test of
the file. This test finds each answer by its call, and holds `performance.now`.

Verified with 2.6 s of delay before call 6 and 1.5 s before call 8: before, the sweep's failure
exactly; after, it passes, and also with 6 s at each.
