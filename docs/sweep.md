# The local sweep

Main's full suite runs on a Mac of ours, not on GitHub: the whole check takes minutes there against
half an hour on GitHub's macOS runner, and every log is kept. When main goes red, a lasting thread in
T3 Code fixes it and a new thread reviews and merges each fix.

`cmd/sweep` is the tool, and its settings with their defaults are in `cmd/sweep/config.go`.
`make sweep-install` installs it as a launchd agent that runs `sweep tick` every two minutes.

## What a tick does

1. **Notice.** It fetches origin/main into the sweep's own clone. A new head is due at once after a
   red sweep, so that a fix is swept as soon as it merges, and two hours after the last sweep began
   when that was green (`-gap`), because a sweep holds the machine's one check slot. A sweep of the
   newest commit covers every merge since the last.
2. **Sweep.** It checks the commit out clean (`git clean -ffdx`) and runs
   `CHECK_ALL=1 GOFLAGS=-count=1 make check`: every phase, no cached test result, in the queue for a
   check slot like any other check. 90 minutes after it has its slot it is stopped and counts as red.
3. **Post.** A `local-sweep` status on the commit: `tree <hash>` when green, the failing tests when
   red, with the issue as its link.
4. **Red.** It opens the one issue labelled `main-red`, or comments on it, with the failing lines, the
   log's path and the pull requests merged since the last green sweep. Then it tells the coordinator.
5. **Green.** It closes the issue and dispatches `release.yml` for a tip of that commit. The build
   stays on GitHub's clean machine.
6. **See to the release.** It follows that run until it has ended. GitHub sometimes has no macOS
   runner, and cancels the job after 15 minutes without a step run: then the run is started again, a
   few times and further apart each time (`cmd/sweep/release.go`). One that failed in its own steps is
   not. A newer green sweep's release replaces it.

While the Mac sleeps nothing runs, and the first tick after it covers all that merged meanwhile. While
it is away no tip is published, and `make promote` promotes the newest commit that was swept green.
`gh workflow run ci.yml --ref main` checks main on GitHub by hand, and
`gh workflow run release.yml -f channel=tip` publishes a tip.

## Running it

| | |
|---|---|
| Install, and again after `cmd/sweep` changes | `make sweep-install`, from a checkout of main |
| The last sweep, its log, the release, the coordinator | `make sweep-status` |
| Sweep now, even a commit that was swept | `go run ./cmd/sweep run` |
| Other settings | `make sweep-install SWEEP_FLAGS=-gap=0` (`go run ./cmd/sweep install -h` lists them) |
| No agents | `make sweep-install SWEEP_FLAGS=-agents=false` |
| Pause | `launchctl bootout gui/$(id -u)/dev.code-foundry.sweep.code-foundry-main` |
| Resume | `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.code-foundry.sweep.code-foundry-main.plist` |
| Remove; the logs, the state and the clone stay | `make sweep-uninstall` |
| Start a release that was given up once more | `gh run rerun <run>`; the sweep does not follow it |

The agent runs the installed executable and not main's code, so that a sweep tool that breaks on main
does not stop the sweep that would tell of it. launchd's environment is minimal, so the install writes
the installing shell's PATH into the plist: install again when a tool moves.

| What | Where |
|---|---|
| Logs, a file for each sweep and launchd's own | `~/Library/Logs/code-foundry/sweep/code-foundry-main/` |
| State, and the coordinator's thread id | `~/Library/Application Support/code-foundry/sweep/code-foundry-main/` |
| The clone | `~/Library/Caches/code-foundry/sweep/code-foundry-main` |

## The agents

- **"Sweep coordinator: main"** lasts. The sweep messages it about every red sweep and about the green
  one that ends a red stretch, and makes a new one when it is gone. It fixes main in its own worktree,
  on branches named `fix/main-red-<sha>`, which the sweep counts.
- **"Sweep reviewer: main #<pr>"** is new for each review, so that it knows nothing of the
  coordinator's reasoning. It merges the fix or sends it back.

Their briefs are `scripts/sweep/coordinator.md` and `scripts/sweep/reviewer.md`. Every message names
them at the swept commit, so that a thread that lasts works by today's rules. The brief also says when
the coordinator stops and tells the user. It does that with a notification and not only on the issue:
the issue is written with the user's own login, and GitHub does not notify them of that.

## What GitHub still runs

- `ci.yml`: a pull request's `attested` job (`scripts/attest.sh`), and once a week the suite on a clean
  machine. That run gates nothing. It finds what passes on the Mac only because of the Mac's state, and
  has an issue of its own, labelled `clean-machine-red` (`scripts/sweep-report.sh`).
- `sweep-retry.yml` runs that weekly run again when no runner took it (`scripts/sweep-retry.sh`).
- `release.yml`: the tips the sweep dispatches, and promotions.
