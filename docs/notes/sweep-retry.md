# Sweep retry: a job that never got a runner is run again

Since 2026-12-20 the sweep after each merge runs on a Mac (`docs/notes/local-sweep.md`); this
retry now serves the weekly clean-machine run of the same jobs (the ci workflow's schedule).

## What happened

On 3 December 2026 four sweeps in a row were red with no failing test (#943, #948). Each
time a macOS job of the sweep (go-test, go-lint or both) ended
`cancelled` with zero steps about 15 minutes after it was queued, with the annotations

    The job was not acquired by Runner of type hosted even after multiple attempts
    Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.

The Linux job passed every time. `needs.<job>.result` for such a job is `abandoned`. A red
sweep publishes no tip, so tips stopped until someone ran `gh run rerun <run> --failed`,
and with merges landing every few minutes the next sweep was often abandoned as well.

## What changed

- `.github/workflows/sweep-retry.yml` starts when the ci workflow finishes red for a push
  to main and runs `scripts/sweep-retry.sh`, which re-runs the failed jobs
  (`gh run rerun --failed`) when every red job of that attempt has no steps.
- It does not re-run when a red job ran a step (a real failure or a timeout), when the run
  has had three attempts, or when a newer sweep exists.
- The main-red report says "It never got a runner" for an `abandoned` job instead of "No
  failing test found in its log".

## Decisions

- **Its own workflow.** A run cannot re-run itself: the re-run API refuses a run that is
  still going, and the `report` job is part of the run.
- **No re-run when a newer sweep exists.** The ci workflow's concurrency group keeps one
  running and one pending run. A re-run of an older run queues as pending and would take
  the place of the pending newer sweep, whose commit would then never be swept. The newer
  sweep covers the older commit anyway.
- **Zero steps is the test,** read from the jobs API (`.steps | length`), not the job's
  conclusion: the API reports `cancelled` both for a job with no runner and for one that
  was stopped while running.
- **The main-red issue is still opened.** The retry may be skipped (newer sweep) or run
  out of attempts, and the issue is what records that main had no green sweep. A green
  re-run closes it.
- **Three attempts.** Each abandoned attempt costs 15 minutes of waiting and no runner
  minutes. On 4 November capacity stayed short for hours (seven promotions failed), so
  the retry is bounded; after the last attempt the job prints a warning and the next
  merge's sweep tries again.
- **go-lint and go-test stay two jobs.** One job would need one runner instead of two,
  but they run in parallel today and have separate build caches (a race build and a vet
  build share little).

## Gotchas

- `workflow_run` uses the workflow file on main, so the retry cannot be tried from a
  branch. `scripts/sweep_retry_test.go` covers the decisions with a fake `gh`.
- The re-run is requested with the workflow's token (`actions: write`). Whether GitHub
  starts `workflow_run` workflows (the next retry, the tip release) for a run re-run by
  that token is checked on the first abandoned sweep after this lands; see the pull
  request.
- The release job itself runs on macOS and can be abandoned the same way. It is not
  retried here: `release.sh` is safe to re-run by hand, and the next green sweep
  publishes a tip that includes everything.
