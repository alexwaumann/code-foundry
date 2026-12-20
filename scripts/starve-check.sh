#!/usr/bin/env bash
# Runs the whole check starved of CPU, round after round, to find the tests that fail only
# when the machine is slow (docs/notes/slow-suite.md). `make starve`; not part of check.
#
#   STARVE_ROUNDS=n   rounds, one after another, up to the first that is red (default 3)
#   STARVE_LOGS=dir   where each round's log goes (default: a new temporary folder)
#
# The check runs at background priority (taskpolicy -b, which its processes, git and the fake
# Claude included, inherit). macOS then gives it what the machine has left, at most a few cores:
# CPU-bound work took 9.5 times as long on an idle M5 Max. It is sized as if it had the whole
# machine (no CHECK_CORES), so every test is several times slower than in a check, and nothing
# else on the machine is slowed: no slot is taken and nobody else's check is starved. Nothing is
# cached (GOFLAGS=-count=1) and the frontend phase runs (CHECK_ALL=1).
set -euo pipefail
cd "$(dirname "$0")/.."
rounds="${STARVE_ROUNDS:-3}"
logs="${STARVE_LOGS:-$(mktemp -d)}"
mkdir -p "$logs"
for r in $(seq 1 "$rounds"); do
  log="$logs/round-$r.log"
  start=$SECONDS
  rc=0
  GOFLAGS=-count=1 CHECK_ALL=1 taskpolicy -b make --no-print-directory check-unlocked >"$log" 2>&1 || rc=$?
  echo "starve: round $r of $rounds: exit $rc after $((SECONDS - start)) s ($log)"
  if [ "$rc" != 0 ]; then
    grep -E '^(--- FAIL|FAIL|panic:)|^\s+--- FAIL| FAIL |✗|×|make.*Error|WARNING: DATA RACE' "$log" | head -40 || true
    exit "$rc"
  fi
done
echo "starve: $rounds rounds green"
