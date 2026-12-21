#!/usr/bin/env bash
# Runs the Go tests and the frontend's tests side by side, the two longest parts of make check
# (docs/notes/check-faster.md). make check calls it once go-lint, mockgen-check and pagelib-check
# have passed: mockgen writes frontend sources and the page library's rebuild writes
# internal/pagelib/dist, which the Go build embeds, so neither may run beside a Go compile.
#
#   scripts/check-side.sh <make>     <make> is the make to run the targets with ($(MAKE))
#
# The frontend's output is kept and printed after the Go tests' (scripts/go-test.sh keeps
# its own until the end too), so that no two outputs interleave. Both always run to the end;
# either failing fails the script.
#
# The two share the check's cores (CHECK_CORES, all of them when unset). The Go tests keep
# them all: GOMAXPROCS bounds each process, not their sum, and the groups average a third
# of the cores, between builds that take all of them. The frontend's threads and vitest's
# workers get CHECK_FRONTEND_SHARE percent of them (default 67), at least one.
#
# A check with less than half the machine (the third of three at once) runs them one after
# the other, as before: two other checks keep the machine busy then, and side by side with
# part of its cores the frontend made that check about 10 s slower.
set -euo pipefail
cd "$(dirname "$0")/.."

make="${1:?usage: check-side.sh <make>}"
ncpu="$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)"
cores="${CHECK_CORES:-$ncpu}"
if [ $((cores * 2)) -lt "$ncpu" ]; then
  go=0
  "$make" --no-print-directory go-test || go=$?
  fe_rc=0
  "$make" --no-print-directory frontend-test || fe_rc=$?
  [ "$go" = 0 ] && [ "$fe_rc" = 0 ]
  exit
fi
fe=$((cores * ${CHECK_FRONTEND_SHARE:-67} / 100))
[ "$fe" -lt 1 ] && fe=1

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

(
  rc=0
  "$make" --no-print-directory frontend-test FRONTEND_CORES="$fe" >"$tmp/frontend.log" 2>&1 || rc=$?
  echo "$rc" >"$tmp/frontend.rc"
) &
fpid=$!

go=0
"$make" --no-print-directory go-test || go=$?
fe_rc=0
wait "$fpid" || fe_rc=$?
cat "$tmp/frontend.log"
[ "$(cat "$tmp/frontend.rc" 2>/dev/null || echo 1)" = 0 ] || fe_rc=1
[ "$go" = 0 ] && [ "$fe_rc" = 0 ]
