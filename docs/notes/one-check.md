# One check at a time, and a sweep at most every two hours (2026-12-21)

On 2026-12-21 the user decided to go back to one `make check` at a time (`CHECK_SLOTS ?= 1`)
and to sweep main at most every two hours while it is green.

## One check at a time

#1365 allowed three checks at once. #1370 then made one check keep most of the Mac
Studio's 18 cores busy: 124 s alone, and its CPU time is about 95 s of the whole machine.
Measured in #1370's rounds, three checks started together:

| | One at a time (124 s each) | Three at once |
|---|---|---|
| First result | 124 s | about 265 s |
| Average | about 250 s | about 320 s |
| Last result | about 370 s | 380 to 390 s |

Three at once finished no sooner, every check but the last waited longer, the load reached
about 100, and most of the races #1369 and #1370 found showed only with three running.

What stays from the parallel work: the queue (first come first served, `cmd/checkslot`),
`CHECK_CORES` sizing (now the whole machine for the one slot), and every fix that makes the
suite pass under load, which still matters for the weekly GitHub run and for checks run
while the Mac is in use. `CHECK_SLOTS=3 make check` still runs three at once.

## The sweep's gap

Swept after every merge, the sweep held the one slot for 3 to 4 minutes per merge, ahead of
the agents' checks. Breaks on main are rare, so `cmd/sweep` now waits `-gap` (2 h) after a
green sweep began before it sweeps again; launchd still ticks every two minutes.

- **After a red sweep there is no gap.** The coordinator's fix is swept as soon as it merges,
  and its two-fixes limit counts as before.
- **A break is found up to two hours later**, and the issue lists every pull request merged
  since the last green sweep, as it already did.
- **Tips** follow the sweeps: at most one every two hours while main is green.
- `go run ./cmd/sweep run` still sweeps at once. `make sweep-install SWEEP_FLAGS=-gap=0`
  sweeps every merge again.

The installed agent runs the installed executable, so the gap needs `make sweep-install`
after this merges.
