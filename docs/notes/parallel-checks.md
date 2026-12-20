# Several `make check` at once on a large Mac (2026-12-20)

`make check` has a machine-wide lock because several at once starved each other on a 12-core
M3 MacBook Pro, half of whose cores are efficiency cores (`docs/notes/ci-rethink.md`). This
measured an M5 Max, 18 cores (6 super, 12 performance, no efficiency cores), 64 GB, with other
agents' work running beside it, and repaired what failed.

## The rule: the lock stays

One check at a time is still the rule everywhere. Three at once held here; four did not, and
were no faster. A limit of three slots would be the next step, not built here.

| At once | Wall time | Per check | Green | Load average, peak |
|---|---|---|---|---|
| 1 | 177 s | 177 s | 1 of 1 | 68 |
| 2 | 279 s | 140 s | 2 of 2 | 70 |
| 3 | 406 to 416 s | 135 to 139 s | 9 of 9, three rounds in a row | 133 to 138 |
| 4 | 556 to 719 s | 139 to 180 s | rounds 14 and 17 green; 15, 18, 20 and 23 not | 105 to 187 |

Every check of four that failed met a racy test, repaired below, and each round found a new
one. A fourth check bought no time over three, only load: a load average near 180 when other agents were
busy, against 135 for three. Core count is a poor sign of what a Mac holds (a 16-core M3 Max
has four efficiency cores, and was never measured), so no rule is drawn from it.
`CHECK_LOCK=` runs without the lock.

## What failed, and why

The first round of four at once failed in all four, and later ones found more. Four causes were
in the app, the others in the tests. No timeout was raised and nothing sleeps, retries or is skipped.

### TestCloseWithWaiters (internal/store/gitops): git's children outlived a cancelled git

`TempDir RemoveAll cleanup: .git/objects: directory not empty`, in 4 of 4.

In the app: `operation.ExecRunner` ended a cancelled command with `exec.CommandContext`'s own
kill, which reaches git and not what git started. The ssh, upload-pack and index-pack of a fetch
that timed out, or that the daemon's shutdown ended, went on writing to a repository whose turn
was over. `clone.ExecRunner` did the same, into the folder that a cancelled clone removes. Both
now end the whole process group (Setsid already made the command its leader), as the project
store did. The desktop store's launchers keep their children (`ExecRunner.KeepChildren`): those
are the user's apps, and its Close promises to leave them.

### TestSetPullRequestDraft and its like (internal/store/gh): the first poll's event

A store polls as it starts, and that poll announces the pull requests it lists. These tests count
the events of their own action and could count that one. `unlisted` was there for it, and their
siblings used it; the draft, checkbox and patch tests now do too.

### TestTwoReadersFetchOnceAnInterval (internal/store/gh): a poll vouched for the copy

The test moves the clock ten poll intervals, so the store's own polls came due. A poll that finds
a pull request unchanged confirms the cached copy, which then needs no fetch: the sooner the polls
ran, the fewer fetches there were. No poll comes due in it now.

### TestHotPollAntiDuplication (internal/store/gh): Polled is not the end of a poll

`Polled` goes out before the next polls are planned. The test waits for `lastPoll`, which is set
after both.

### TestCreateSpawnsClaude and two more (internal/store/thread): connected already

They read the thread once Create or a reconnect had returned, and wanted it starting. The fake
Claude could answer the handshake first. `CF_FAKE_CLAUDE_INIT_GATE` holds its answer until the
test has looked.

### TestActions/projects/project.worktree.remove (internal/daemon/daemontest): nobody heard the branch go

In the app: removing a worktree with its branch is two steps, and the file watcher can have the
project read between them. That reading announced the removal with the branch still there, and the
removal's own reading then found nothing new to say, so whatever showed the branch kept it.
`RemoveWorktree` now tells who shows refs that they moved, after its reading.
`TestBranchOfARemovedWorktreeIsShown` has the reading come at that moment every time.

### TestTakeHasWhatIsToBeSeen (internal/bus): what was missed is newer than the last look

The reader noted the state before `Take` and used the note when `Take` said it missed something.
A change between the two is part of what it missed. It looks again now, as a real reader does.

### TestSettledPageHasTheMessage (internal/api): an action before the first value

An action does not wait for a watch that has shown nothing yet, as its first value will have what
the action did. The test changed the dashboard while the first read was on its way, and wanted a
message to wait for. It takes the first value before it changes anything now.

### TestPageWatchStreams (internal/api): a page that is over was still on the list

In the app: a page's stream ends with its context, and a goroutine takes the page off the pool's
list a moment later. `ChangePageWatches` and `SettlePageWatches` answered in between as if it were
there. They now ask whether it is over. A window did not notice: it names each stream anew.

### TestConnectWaitsForShuttingDownDaemon (internal/client), TestLockWait (internal/daemon): a lock freed on a timer

They freed the lock after a set time, by which the next daemon was to have found it busy. A test's
daemon now says when it begins to wait (`daemon.Options.LockBusy`), and TestLockWait, which has one
process, runs in synctest.

### TestConfigWritersTakeTurns (internal/store/project): git dies at a worktree being added

In the app, by way of git: `git worktree add` makes `.git/worktrees/<name>/commondir` empty and
then fills it. A git that looks at every worktree (`worktree add`, `list` and `remove`,
`branch -D`) and reads it in between dies: "failed to read ... commondir: Result too large". Two
worktrees made at once could meet it. `runListing` waits until the file is whole, at most a second,
and runs the command again. A lock of ours would have to last for the whole checkout and would not
cover a git in a terminal. `git switch` through gitops looks at the worktrees too, and is as it was.

### TestDownload (internal/store/dictation), TestWaitingOnBackgroundWorkUntilTheReport (internal/store/thread): what follows a state

The state a test waited for is there before what it checked next: Enable is called after the
download is said to be over, and an update arrives after the snapshot has it (`bus.Commit`). They
wait for the engine, and read up to the last update.

### TestConnStalledWrite (internal/claudestream): the deadline passed before the write

Its send is to stall with half a line written, and had 200 ms, which could be over before the first
byte. The first bytes are now written whatever the deadline.

### TestArtifactActions (internal/api): one clock for the whole test

Some forty calls had 15 s together. Alone they take 0.2 s, beside 35 other copies 3 s, and in one
round, with a load average up to 181, all four checks went over it, each at another line. The
temporary directory they share makes no difference. This is a limit removed, not a race repaired:
no step is about time, each waits for the same thing as before, and `go test` ends one that hangs.
Other tests of this package have such a limit of 5 to 20 s and have not met it.

### TestBackendLargeValues (internal/store/plugin): two clocks for one command

The tests' `invoke` gave each plugin command 10 s beside the manifest's own limit, 20 s here, which
the store applies. 24 MB through JSON under the race detector took longer than the first in one
round. Only the command's own limit is left. As above, nothing raced but the machine.

### TestBackgroundEndHoldsTheEffortRestartForClaudesTurn (internal/store/thread): a data race in a test

`restartBegun` read `runner.st.restart`, which belongs to the runner's goroutine, from the test's.
It reads it on the runner's goroutine now (`verbItem`). The race detector reported it once and
not again in 120 runs of the old test, so its report is the evidence.

### TestRenderedSetEffortGap and its like (internal/store/thread): a manager read too late

`sendAsync` read `re.m` on its own goroutine, and a restart puts another manager in that field. When
the goroutine ran after the restart, the race detector reported it and the send went to the new
manager instead of being held by the stopped one. It takes the manager before it starts.

### TestMutationsPatchFullInPlaceZeroRefetch (internal/store/gh): the first poll, again

`after ready: ... refreshing=true`. The store polls once when it starts; a poll whose fingerprint
was sent after the test's read, and after an action moved #1, marks the patched copy stale. Each
subtest that asserts a current copy waits for that poll first (`firstPollDone`). Forcing the poll
late with delays did not reproduce it (0 of 240), so this is from reading `copyState.follow`.

### pullRequestDiff.test.tsx, markdownFolder.test.tsx (gui/frontend): a module and a timer

`loadSDK` resets the modules, so the first wait of a test, one second, had the patch or Markdown
parser to load too. `openPage` loads it before any wait. The page client's 1.5 s start-up timer
could fire once the DOM was gone (`requestAnimationFrame is not defined`): `loadSDK` now ends
the client's timers with the test, as a page's go with its document.

## Before and after

`-race` binaries, the old tests and then the fixed ones under the same load.

| Test | Before | After |
|---|---|---|
| TestSetPullRequestDraft, 80 runs | 11 failures | 0 |
| TestTwoReadersFetchOnceAnInterval, 80 runs | 6 | 0 |
| TestMutationsPatchFullInPlaceZeroRefetch, 80 runs | 1 | 0 |
| TestCloseWithWaiters, 120 runs, 80 processes at once | 3 | 0 |
| TestTakeHasWhatIsToBeSeen, 240 runs | 7 | 0 |
| TestSettledPageHasTheMessage, 5 runs, the first read 50 ms later (only for the check) | 5 | 0 |
| TestPageWatchStreams, 3 runs, the page let go of 50 ms later (only for the check) | 3 | 0 |
| TestConnectWaitsForShuttingDownDaemon, 3 runs, the daemon 1.5 s later (only for the check) | 3 | 0 |
| TestGitDuringAWorktreeAdd, an entry half made on purpose | 4 of 5 cases | 0 |
| TestDownload, 3 runs, Enable 50 ms later (only for the check) | 3 | 0 |
| TestWaitingOnBackgroundWorkUntilTheReport, 3 runs, events 30 ms later (only for the check) | 3 | 0 |
| TestConnStalledWrite, 5 runs, the write 250 ms later (only for the check) | 5 | 0 |
| TestBackendLargeValues, 2 runs, the call 11 s later (only for the check) | 2 | 0 |
| The three thread tests, 5 runs each, the read 300 ms later (only for the check) | 15 of 15 | 0 |
| TestBranchOfARemovedWorktreeIsShown, against the old and the new store | fails | 0 of 10 |
| The two frontend files, the parsers 1.5 s to load (only for the check) | 2 of 14 tests | 0 |
| A test that ends with its DOM gone and waits 1.7 s (only for the check) | ReferenceError | none |
| The effort tests, 3 runs, the send 700 ms later (only for the check) | 3 | 0 |

TestHotPollAntiDuplication did not fail in 80 runs of the old test; its race is from reading the code.
