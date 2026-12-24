# The local sweep: main's suite runs on the Mac Studio, not GitHub (2026-12-20)

On 2026-12-20 the user decided that main's full suite would stop running on GitHub after
each merge. It now runs on the Mac Studio after every merge. When main goes red, one T3
thread fixes it and one more reviews and merges the fix.

The reason is speed. On GitHub's 3-core macOS runner the Go tests took 30 to 36 minutes,
against a 45-minute step limit, and one run was cancelled at 60 minutes with no log kept.
On the Mac Studio the whole check takes about 3 minutes, and every log is kept.

## How it works

`cmd/sweep` is a small tool. `make sweep-install` builds it and installs it as a launchd
agent, `dev.code-foundry.sweep.code-foundry-main`, which runs `sweep tick` every two
minutes. A tick does this:

1. **Notice.** It fetches origin/main into the sweep's own clone. If main's newest commit
   has not been swept yet, and the sweep is due, it sweeps that commit. After a red sweep
   it is due at once, so a fix is swept as soon as it merges. After a green one it is due
   two hours after that sweep began (`-gap`, changed on 2026-12-21: `docs/notes/one-check.md`).
   Only commits on origin/main are swept. A sweep of the newest commit covers every merge
   since the last one.
2. **Sweep.** It checks out the commit, clean (`checkout --force` then `git clean -ffdx`),
   and runs `CHECK_ALL=1 GOFLAGS=-count=1 make check`:
   - `CHECK_ALL=1` runs every phase.
   - `-count=1` means no cached test results.
   - `make check` takes a check slot like any other check (`docs/notes/parallel-checks.md`),
     so the sweep waits its turn behind the worktrees' checks, and they behind it.

   A pending `local-sweep` status goes on the commit when the sweep starts. A sweep that
   runs past 90 minutes is stopped with its whole process group and counts as red.
3. **Post.** A `local-sweep` commit status goes on the swept commit:
   - Green: the description is `tree <hash>`.
   - Red: the description is the failing tests (as many as fit in 140 characters, then
     `+N`) and the tree. On red, the status's link is the issue.
4. **Red.** It opens the one issue labelled `main-red`, or comments on it if it is open.
   The issue gives the failing lines from the log, the log's path, and the pull requests
   merged since the last green sweep. Then the sweep tells the coordinator (below).
5. **Green.** It closes the issue and starts the tip release:
   `gh workflow run release.yml -f channel=tip -f commit=<sha>`. The build stays on
   GitHub's clean machine. If the green sweep ends a red stretch, the sweep tells the
   coordinator.
6. **See to the release.** Every tick after that looks at the release's run until it has
   ended, and starts it again if GitHub had no runner for it (below).

While the Mac sleeps or is off, nothing runs. launchd starts the missed tick on wake, and
that tick sweeps main's newest commit, so all the merges made meanwhile are covered at once.

`gh`'s own login posts the statuses and the issues, and `t3` talks to the local T3 Code
server. No script, plist or log holds a secret.

## A release that no runner took

GitHub sometimes has no macOS runner: the release job waits 15 minutes and is cancelled
without having run a step ("The job was not acquired by Runner of type hosted even after
multiple attempts"). Two of the six release runs of 2026-12-21 were lost that way, and with no
later merge main's newest green commit stayed without a tip. So the sweep keeps the
newest green commit's release in its state (`cmd/sweep/release.go`), and a tick does this:

- **While the run goes on:** one `gh api` call.
- **No runner took it** (the run is red and no red job ran a step, the test
  `docs/notes/sweep-retry.md` settled on): it is started again 30 minutes after it ended,
  then after 1 hour, then after 2, and then given up: four starts in under five hours.
  Nothing is called between a lost run and the next start. A start that `gh` could not make
  counts and waits the same way. If another release is running or queued, the start waits
  for it, ten minutes at a time: GitHub keeps one pending job in the workflow's concurrency
  group, and one more could cancel a promotion.
- **It failed in its own steps,** timed out or was cancelled: it is not started again. The
  failed run on GitHub, the sweep's log and `make sweep-status` show it.
- **A newer green sweep** replaces it: that commit's release covers everything. A red sweep
  does not; the newest green commit is still worth a tip.

One commit gets one release. The lost run is re-run (`gh run rerun`) rather than a second
one dispatched, GitHub refuses to re-run a run that is going, and before every start the
sweep looks for a `v*` tag on the commit. It is the whole run, not `--failed`, so that
`pick` decides again whether the commit may still be tagged. A start is saved before it is
made: if its answer is lost, the next tick looks for a run created since, and starts nothing.

`make sweep-status` has a `release` line with how it stands, the next look and the run.
After it is given up or has failed, `gh run rerun <run>` starts it once more by hand; the
sweep does not watch that one. It also finishes a release that failed between its tag and
its assets, which the sweep, seeing the tag, never starts.

A state file from before this has no release in it. The first tick finds the run that its
last green sweep started, and sees to that one.

## Where things are

| What | Where |
|---|---|
| The agent | `~/Library/LaunchAgents/dev.code-foundry.sweep.code-foundry-main.plist` |
| The executable | `~/Library/Application Support/code-foundry/sweep/bin/code-foundry-sweep` |
| State (last sweep, last green, its release, the coordinator) | `~/Library/Application Support/code-foundry/sweep/code-foundry-main/state.json` |
| The coordinator's thread id | `coordinator` in the same folder |
| The clone | `~/Library/Caches/code-foundry/sweep/code-foundry-main` |
| Sweep logs (the newest 40), and launchd's own output | `~/Library/Logs/code-foundry/sweep/code-foundry-main/` (`<UTC time>-<sha>.log`, `launchd.log`) |

`make sweep-status` prints the last sweep, its log, what failed, the release and the coordinator. To
read a sweep's log, open the newest file in the logs folder, or the path that the issue,
the status or `make sweep-status` gives.

## The agents

There is one lasting thread in T3 Code per swept branch, however often main goes red, and
a short-lived reviewer under it for each review:

- **"Sweep coordinator: main"** is made once, at `make sweep-install`, and pins itself.
  The sweep sends it a message about every red sweep, and about the green sweep that ends
  a red stretch. A message to a busy coordinator is queued as its next turn. The
  coordinator fixes main itself, in its own worktree, on branches named
  `fix/main-red-<sha>`. It opens the pull request in the order that AGENTS.md
  gives (`make check`, commit, push, `make attest`, `gh pr create`).
- **"Sweep reviewer: main #<pr>"** is new for each review: the coordinator starts it with
  `delegate_task` (role review, a worktree of its own), so it is nested under the
  coordinator and fresh by construction. It gets the reviewer's brief, the sweep's report
  and the pull request, but none of the coordinator's conclusions. It checks `attested`,
  reads the diff, and either merges (`gh pr merge --merge`) or ends with its findings,
  which send the pull request back to the coordinator.

Their briefs are in the repository: `scripts/sweep/coordinator.md` and
`scripts/sweep/reviewer.md`. A change to a brief is reviewed like any other change. Every
message from the sweep names the brief's path at the swept commit and asks the
coordinator to read it again, so a long-lived thread works by the current rules and not by
what it remembers. The coordinator points each reviewer at its brief at the same commit.

The sweep keeps the count. Each red message says how many fix branches merged since the
last green sweep. At two, the message says the limit is reached, and the coordinator
stops and tells the user. It also stops for:

- a fix that needs a decision: an on-disk migration, a change to the public contract, or
  a change to what the app does that nobody agreed to;
- three send-backs of one fix;
- a fix's pull request closed by someone else.

To tell the user, the coordinator comments on the issue, sends a `PushNotification`
(desktop, and phone through Remote Control), and marks its pinned thread unread. The issue
alone would not do: it is written with the user's own login, so GitHub does not notify the
user of it.

If the recorded coordinator is gone (`t3 thread show` says it is no longer available, or
it is archived), the sweep makes a new one and says so on the issue. That is the only other
time the sweep starts a thread.

## Stopping and starting

- **Stop:** `make sweep-uninstall` unloads and removes the agent. A sweep that is running
  finishes. The logs, the state and the clone stay.
- **Start again:** run `make sweep-install` from a checkout of main. Run it again after
  `cmd/sweep` changes: the agent runs the installed executable, not main's code. The
  briefs are read from the swept commit, so they need no reinstall.
- **Pause for a while** without removing anything:
  `launchctl bootout gui/$(id -u)/dev.code-foundry.sweep.code-foundry-main`.
  To resume, run `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.code-foundry.sweep.code-foundry-main.plist`.
- **Sweep now,** even if main's head was swept already: `go run ./cmd/sweep run`.
- **Stop the agents only:** reinstall with `make sweep-install SWEEP_FLAGS=-agents=false`.

## When the Mac is away for days

Nothing gates on the sweep while it is away, except tips: no tip is published, and
`make promote` promotes the newest commit that was swept green. Merges go on as usual.

When the Mac is back, the next tick sweeps main's newest commit once, which covers
everything merged meanwhile. If it is red, the issue lists every pull request merged since
the last green sweep.

To get a tip or a check while it is away:

- `gh workflow run ci.yml --ref main` runs the clean-machine jobs on GitHub.
- `gh workflow run release.yml -f channel=tip` publishes a tip of main's head by hand.

Neither one posts a `local-sweep` status.

## GitHub

- **`ci.yml`** keeps the pull requests' `attested` job. The push-to-main jobs are gone.
  The same jobs (go-test, go-lint, frontend) run weekly on a clean machine (Sundays 06:00
  UTC, and `workflow_dispatch` as before). That run gates nothing. It tells of anything
  that passes on the Mac only because of the Mac's state. A red weekly run opens or
  comments on its own issue, labelled `clean-machine-red` (`scripts/sweep-report.sh`), and
  the next green one closes it.
- **`sweep-retry.yml`** now re-runs a weekly run whose red jobs never got a runner,
  instead of a push sweep.
- **`release.yml`** no longer starts on `workflow_run` of ci. The sweep dispatches it with
  `commit=`. A promotion (`channel=stable`) releases the newest commit on main whose
  `local-sweep` status is green (`scripts/sweep-green.sh`: one GraphQL query over main's
  newest hundred commits). Tags from the workflow's token still cannot reach a commit
  from before a workflow change on main (`docs/notes/ci-rethink.md`). Such a tip is
  skipped with a warning, as before.

## Decisions

- **A clone of its own, not a worktree of the user's checkout.** A worktree would show
  in the project's worktree list in the app and in T3. The clone is partial
  (`--filter=blob:none`), so it holds the history and only the blobs a checkout needs.
- **`git clean -ffdx` every sweep.** Nothing from an earlier sweep can make this one pass.
  `node_modules` comes back from Bun's cache, and the Go build cache, ghostty-vt,
  whisper.cpp and ripgrep live in the per-user caches as for any check. Compiled packages
  are reused, test results are not (`-count=1`).
- **The installed executable, not main's code.** A sweep tool that breaks on main must not
  stop the sweep that would tell of it. The briefs are the exception: they are text the
  coordinator reads at the swept commit.
- **The counting is the sweep's, the judgement is the coordinator's.** The sweep counts
  fix merges from main's first-parent history (`Merge pull request #N from
  <owner>/fix/main-red-…`). The coordinator decides whether a new red sweep is the same
  failure as the one it is fixing.
- **Paths are written from `~`** in what is published (the issue), so nothing of the
  machine's user appears on GitHub.
- **Only the T3 CLI.** T3 Code's CLI can start a thread (`t3 thread start`), message one
  (`t3 thread send`, which queues for a busy thread) and read one (`t3 thread show --json`).
  It cannot pin a thread or send a notification. Those are T3's MCP tools, and the local
  MCP endpoint needs an OAuth credential, which a launchd job would have to keep as a
  secret. So the coordinator does them with its own tools.
- **A new reviewer for each review,** not one reused with a cleared context: a delegated
  child starts with nothing but its task, so it cannot carry an earlier review's
  conclusions, and the coordinator stays the only lasting thread.

## Gotchas

- `make check` in the clone runs `scripts/check-commits.sh` against origin/main. On main
  that is nothing; on a test branch every commit must have a conventional subject.
- launchd gives the agent a minimal environment, so `make sweep-install` writes the
  installing shell's PATH into the plist (go, bun, gh, git, cmake, t3). If a tool moves,
  reinstall.
- A tick that finds a sweep running exits at once (the state folder's `lock`, a kernel
  lock). A sweep and its waiting for a check slot can take longer than the two-minute
  interval.
- The pending status says `sweeping since HH:MM UTC`. A Mac that sleeps in the middle of a
  sweep leaves it pending until the sweep finishes after waking.
