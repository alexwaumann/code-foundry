#!/usr/bin/env bash
# Runs the whole check on a slow machine on purpose, round after round, to find the tests that
# fail only when the machine is slow (docs/notes/slow-suite.md). `make starve`; not part of check.
#
#   STARVE_ROUNDS=n   rounds, one after another, up to the first that is red (default 3)
#   STARVE_LOGS=dir   where each round's log goes (default: a new temporary folder)
#   STARVE_LOAD=n     how many times slower the frontend phase runs (default 4)
#
# The two phases are slowed differently, as docs/notes/slow-suite.md says why:
#
#   - Go (go-check: vet, staticcheck, contractlint, go test) runs at background priority
#     (taskpolicy -b, which its processes, git and the fake Claude included, inherit). macOS
#     gives it what the machine has left, at most a few cores: CPU-bound work took 9.5 times as
#     long on an idle M5 Max. Go's tests wait for events, so no slowness may fail them.
#   - The frontend (frontend-check: typecheck, lint, vitest) runs beside busy loops that leave
#     every one of its processes about 1/STARVE_LOAD of a core: a realistic load, about twice
#     the worst case of three checks at once. A UI test's findBy has a limit, which is how it
#     finds out that something never came; it has to hold at this load. The probe's times are
#     printed: alone (on an idle M5 Max, 0.8 s; more when the machine is busy already) and with
#     the loops. The slowdown that counts is against the idle machine.
#
# Each phase is sized as if it had the whole machine (no CHECK_CORES). Nothing is cached
# (GOFLAGS=-count=1). No slot is taken; the Go phase slows nobody else, the frontend phase's
# loops do, for its minute or so.
set -euo pipefail
cd "$(dirname "$0")/.."
rounds="${STARVE_ROUNDS:-3}"
logs="${STARVE_LOGS:-$(mktemp -d)}"
load="${STARVE_LOAD:-4}"
ncpu="$(getconf _NPROCESSORS_ONLN)"
mkdir -p "$logs"

hogs=()
stop_hogs() {
  if [ "${#hogs[@]}" -gt 0 ]; then
    kill "${hogs[@]}" 2>/dev/null || true
    wait "${hogs[@]}" 2>/dev/null || true
  fi
  hogs=()
}
trap stop_hogs EXIT

now() { perl -MTime::HiRes=time -e 'printf "%.3f\n", time'; }
# probe: ncpu copies of a short CPU-bound loop at once, as the frontend's workers are; prints
# the seconds they took.
probe() {
  local t0 i pids=()
  t0="$(now)"
  for i in $(seq 1 "$ncpu"); do
    awk 'BEGIN { for (i = 0; i < 3e7; i++) x += i }' &
    pids+=($!)
  done
  wait "${pids[@]}"
  echo "$(now) - $t0" | bc
}

for r in $(seq 1 "$rounds"); do
  log="$logs/round-$r.log"
  start=$SECONDS
  rc=0
  {
    echo "== go-check at background priority"
    GOFLAGS=-count=1 taskpolicy -b make --no-print-directory go-check || rc=$?
    if [ "$rc" = 0 ]; then
      alone="$(probe)"
      for i in $(seq 1 $(((load - 1) * ncpu))); do
        sh -c 'while :; do :; done' &
        hogs+=($!)
      done
      loaded="$(probe)"
      echo "== frontend-check beside $(((load - 1) * ncpu)) busy loops: the probe took ${alone} s alone, ${loaded} s with them ($(echo "scale=1; $loaded / $alone" | bc)x)"
      make --no-print-directory frontend-check || rc=$?
      stop_hogs
    fi
  } >"$log" 2>&1
  echo "starve: round $r of $rounds: exit $rc after $((SECONDS - start)) s ($log)"
  grep '^== frontend-check' "$log" || true
  if [ "$rc" != 0 ]; then
    grep -E '^(--- FAIL|FAIL|panic:)|^\s+--- FAIL| FAIL |✗|×|make.*Error|WARNING: DATA RACE' "$log" | head -40 || true
    exit "$rc"
  fi
done
echo "starve: $rounds rounds green"
