# The sweep's go-test timeout and build cache

2026-12-02. Every sweep on main was cancelled at go-test's 20-minute limit, so no tip was
released and the `main-red` issue stayed open. Nothing hung: the job had taken 17 to 19.5
minutes since 20 November and the suite grew past the limit.

## What the runs showed

- Summed package test time went from 1,760 s (21 November) to 1,959 s (2 December). The
  largest: `internal/store/thread` 475 s, `internal/store/project` 327 s,
  `internal/store/plugin` 206 s, `pluginsdk/ui` 172 s.
- The runner has 3 cores, so `scripts/go-test.sh` splits nothing there
  (`check-speed.md`) and the run is one plain `go test -race`.
- setup-go's cache is keyed on `go.sum` and saved only when that key is new. The one in
  use was saved on 17 November, so each sweep recompiled, with `-race`, every package
  changed in the two weeks since.

## Decisions

- **Limit 30 minutes.** The limit stops a hang; it must not cut a full run short.
- **A build cache saved per commit** for go-test and go-lint (`go-cache` input of
  `.github/actions/setup-go-ghostty`): key ends in the commit, restored from the newest
  earlier save by prefix. The two jobs have separate caches because a race build and a
  lint run fill different entries, and the first job to finish would otherwise be the
  only one saved. Release keeps setup-go's own cache: it builds without `-race`, once
  per tip.
- A job that fails or times out saves nothing (actions/cache saves on success only); the
  next run restores the last green save.
- Go removes build cache entries unused for five days, so the saved cache does not grow
  without bound. Old saves are evicted by GitHub (least recently used, 10 GB per repo).

## Not done, and when to do it

How much the fresh cache saves was not measured before this change. If go-test still
takes more than about 15 minutes with a warm cache, split it into two or three macOS
jobs (thread / project and plugin / the rest). That costs more macOS runners per sweep,
and go-lint already waited ten minutes for one on 2 December.

## 2026-12-16: the limit again

Two sweeps in a row ran out of the 30 minutes, the second while still compiling. Nothing hung:
the job takes 8 to 29 minutes, by the runner and by how much has to be compiled, and a run that
was cut saved no cache, so the next had as much to compile or more. The limit is now 45 minutes,
on the step and not the job, and a job that fails saves what it compiled.
