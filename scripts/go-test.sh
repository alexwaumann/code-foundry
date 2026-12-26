#!/usr/bin/env bash
# Runs the Go tests (`make go-test`, in make check and in the sweep): go test -race over
# both modules, with the slow packages split. `scripts/go-test.sh fsevents` runs only the tests
# on a real FSEvents stream (make fsevents-test).
#
# go test runs packages side by side but, without t.Parallel, one package's tests one
# after another, and three packages hold most of the suite's time in hundreds of short
# tests. Each of those is run as several `go test -run` processes at once, every test in
# exactly one of them: the isolation packages already have from each other, with no change
# to a test. The groups go through `go test`, not a compiled test binary, so an unchanged
# package's results stay cached. A package of parallel tests (internal/store/thread) is
# split too: SQLite's allocator has one lock per process, which many stores in one process
# wait for.
#
#   GO_TEST_SPLIT="pkg:groups[:parallel] ..."
#                                    the packages to split and into how many groups on a
#                                    12-core machine; the count follows the cores, more
#                                    on more and fewer on fewer, and one group is the plain
#                                    run. parallel is each group's -parallel. Empty: no
#                                    splitting.
#   CHECK_CORES                      the cores to size by: make check sets it to the
#                                    check's share of the machine. Unset: all of them.
#   FSEVENTS_RAN                     1: make check's fsevents-test step has run the tests on a
#                                    real FSEvents stream (TestFSEvents…), which are left out
#                                    here. Unset: they run here with the rest.
set -euo pipefail

# The race detector, but not in SQLite's translated C (a quarter of a million lines) and
# the libc it runs on: watching every memory access there took more than a third of the
# suite's CPU time. Their Go driver, modernc.org/sqlite itself, stays in: it is what reads a query's
# arguments, so a []byte changed meanwhile is still reported, as is any race in our code.
RACE=(-race -gcflags=modernc.org/sqlite/lib=-race=false -gcflags=modernc.org/libc=-race=false)

# The tests on a real FSEvents stream, alone and before anything else (make fsevents-test). Their
# waits have no limit of their own; ten minutes holds the probe's five, a stream that stood still
# for 2m15s, and the tests after it.
if [ "${1:-}" = fsevents ]; then
  exec go test "${RACE[@]}" -timeout 10m -run '^TestFSEvents' ./internal/store/project
fi

# go takes a -gcflags pattern that matches nothing without a word, so look at what it
# compiled: expect_race <yes|no> <package> <function> fails unless the function calls the
# detector (yes), or does not (no).
expect_race() {
  local want="$1" pkg="$2" fn="$3" archive got
  archive="$(go list "${RACE[@]}" -export -f '{{.Export}}' "$pkg")" || return 1
  got="$(go tool objdump -s "$fn" "$archive" | awk '/^TEXT/ { f = 1 } /runtime\.race/ { r = 1 } END { print !f ? "unknown" : r ? "yes" : "no" }')"
  [ "$got" = "$want" ] && return 0
  echo "go-test: race detector in $pkg ($fn): $got, want $want; see RACE in scripts/go-test.sh" >&2
  return 1
}
expect_race no modernc.org/sqlite/lib '\.Xsqlite3_step$'
expect_race no modernc.org/libc '\.Xmalloc$'
expect_race yes modernc.org/sqlite '\.\(\*conn\)\.bindBlob$'
expect_race yes ./internal/db '\.OpenWith$'

# The guard for a hang: a test binary that runs longer fails with every goroutine's stack.
# It is go test's default, set here so that it stays well under the 45-minute step of GitHub's
# weekly run, which would cancel the job with no log. No test waits for a time of its own
# instead; one starved check's slowest package took about 6 minutes.
TIMEOUT=(-timeout 10m)

# The real-FSEvents tests, when the check's step has run them (Makefile fsevents-test).
SKIP=()
[ "${FSEVENTS_RAN:-}" = 1 ] && SKIP=(-skip '^TestFSEvents')

SPLIT="${GO_TEST_SPLIT-internal/store/thread:4:3 internal/store/plugin:4 internal/store/project:4 internal/store/gh:2}"
cores="${CHECK_CORES:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)}"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# job <name> <command...>: run the command in the background, its output kept for the
# end so that concurrent jobs do not interleave.
names=()
job() {
  local name="$1"
  shift
  names+=("$name")
  (
    if "$@" >"$tmp/$name.log" 2>&1; then echo 0 >"$tmp/$name.rc"; else echo $? >"$tmp/$name.rc"; fi
  ) &
}

split_pkgs=()
n=0
for entry in $SPLIT; do
  IFS=: read -r pkg want parallel <<<"$entry"
  groups=$(((want * cores + 6) / 12))
  [ "$groups" -lt 2 ] && continue # one group is the plain run below
  # Every test, example and fuzz seed go test would run in the package. A listing that
  # fails (the package does not compile) leaves the package to the plain run, which
  # reports it.
  if ! list="$(go test "${RACE[@]}" -list '^(Test|Example|Fuzz)' "./$pkg" 2>/dev/null | grep -E '^(Test|Example|Fuzz)')"; then
    continue
  fi
  if [ ${#SKIP[@]} -gt 0 ] && ! list="$(printf '%s\n' "$list" | grep -v '^TestFSEvents')"; then
    continue
  fi
  split_pkgs+=("$pkg")
  total="$(printf '%s\n' "$list" | wc -l | tr -d ' ')"
  covered=0
  for i in $(seq 0 $((groups - 1))); do
    group="$(printf '%s\n' "$list" | awk -v n="$groups" -v i="$i" 'NR % n == i')"
    [ -n "$group" ] || continue
    covered=$((covered + $(printf '%s\n' "$group" | wc -l)))
    n=$((n + 1))
    job "split-$n" go test "${RACE[@]}" "${TIMEOUT[@]}" ${parallel:+-parallel "$parallel"} -run "^($(printf '%s\n' "$group" | paste -sd'|' -))\$" "./$pkg"
  done
  if [ "$covered" -ne "$total" ]; then
    echo "go-test: $pkg: the groups hold $covered of $total tests" >&2
    exit 1
  fi
done

# Everything else, as one go test.
rest="$(go list ./...)"
for pkg in ${split_pkgs[@]+"${split_pkgs[@]}"}; do
  rest="$(printf '%s\n' "$rest" | grep -v -E "/$pkg\$")"
done
# shellcheck disable=SC2086 # one argument per package
job rest go test "${RACE[@]}" "${TIMEOUT[@]}" ${SKIP[@]+"${SKIP[@]}"} $rest
# The part of the GUI that only `make gui-drive` has.
job drive go test "${RACE[@]}" "${TIMEOUT[@]}" -tags mcp -run '^TestDrive' ./gui
# pluginsdk/ is its own module, so ./... does not reach it.
job pluginsdk sh -c "cd pluginsdk && go test -race ${TIMEOUT[*]} ./..."

wait
failed=0
for name in "${names[@]}"; do
  cat "$tmp/$name.log"
  if [ "$(cat "$tmp/$name.rc" 2>/dev/null || echo 1)" != 0 ]; then failed=1; fi
done
exit "$failed"
