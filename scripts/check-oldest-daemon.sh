#!/usr/bin/env bash
# Checks that OLDEST_DAEMON (gui/frontend/src/lib/update.ts) is not newer than the build that
# this branch becomes on main. A window with a newer number calls its own daemon too old, and
# asks for a restart that changes nothing. A branch that changes the number (against where it
# left main) needs what its own daemon brings, so the number is then exactly what it becomes:
# an older one is a build of main without the change, which the window would take for new
# enough. Such a branch rebased onto a newer main has to move the number with it.
#
# A tip's number is the count of main's first-parent commits since the last release
# (scripts/next-version.sh), and a merged pull request is one, however many commits it has. So
# a branch becomes main's count where it left main, plus one, and next-version.sh --tip on the
# branch itself counts the branch's commits instead.
#
#   scripts/check-oldest-daemon.sh                          # from git
#   scripts/check-oldest-daemon.sh --oldest V --becomes V [--changed]   # tests: no git
#
# Run by `make check` and `make attest`. Without a release tag or origin/main it checks nothing
# and says so.
set -euo pipefail

FILE="gui/frontend/src/lib/update.ts"
OLDEST=""
BECOMES=""
CHANGED=""
while [ $# -gt 0 ]; do
	case "$1" in
	--oldest)
		OLDEST="$2"
		shift 2
		;;
	--becomes)
		BECOMES="$2"
		shift 2
		;;
	--changed)
		CHANGED=1
		shift
		;;
	*)
		echo "check-oldest-daemon: unknown argument $1" >&2
		exit 2
		;;
	esac
done

if [ -z "$BECOMES" ]; then
	cd "$(dirname "$0")/.."
	OLDEST="$(sed -n 's/^export const OLDEST_DAEMON = "\(.*\)";$/\1/p' "$FILE")"
	tag="$(git tag --merged HEAD --list 'v*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1 || true)"
	if [ -z "$tag" ] || ! base="$(git merge-base origin/main HEAD 2>/dev/null)"; then
		echo "check-oldest-daemon: no release tag or no origin/main to count from; not checked" >&2
		exit 0
	fi
	before="$(git show "$base:$FILE" 2>/dev/null | sed -n 's/^export const OLDEST_DAEMON = "\(.*\)";$/\1/p' || true)"
	if [ "$before" != "$OLDEST" ]; then CHANGED=1; fi
	n="$(git rev-list --first-parent --count "$tag..$base")"
	# On main itself, with nothing changed, nothing more is merged.
	if [ "$base" != "$(git rev-parse HEAD)" ] || [ -n "$(git status --porcelain)" ]; then n=$((n + 1)); fi
	BECOMES="$(scripts/next-version.sh --tip --tip-count "$n" 2>/dev/null)"
	# At the release's own commit there is no tip.
	BECOMES="${BECOMES:-$tag}"
fi

VERSION='^v([0-9]+)\.([0-9]+)\.([0-9]+)(-tip\.([0-9]+))?$'
# key is a version as a number that sorts: a stable comes after its own tips.
key() {
	[[ "$1" =~ $VERSION ]] || {
		echo "check-oldest-daemon: '$1' is not a version, vX.Y.Z or vX.Y.Z-tip.N" >&2
		exit 1
	}
	printf '%d%04d%04d%06d' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}" "${BASH_REMATCH[5]:-999999}"
}
oldest="$(key "$OLDEST")"
becomes="$(key "$BECOMES")"
if [ "$oldest" -gt "$becomes" ]; then
	echo "check-oldest-daemon: OLDEST_DAEMON is $OLDEST, and this branch becomes $BECOMES on main: its window would call its own daemon too old. Write $BECOMES in $FILE." >&2
	exit 1
fi
if [ -n "$CHANGED" ] && [ "$oldest" -lt "$becomes" ]; then
	echo "check-oldest-daemon: this branch changes OLDEST_DAEMON to $OLDEST, and becomes $BECOMES on main: a daemon from $OLDEST up to the one before $BECOMES lacks what this window needs, and the window would take it for new enough. Write $BECOMES in $FILE." >&2
	exit 1
fi
