#!/bin/bash
# try.sh: a try build, an app of its own to hand to the user beside their real one, built from
# what is checked out (.claude/skills/try-build). The Makefile's try targets call it.
#
#   try.sh make NAME [--seed a,b|all] [--seed-file FILE]... [--fresh] [--claude real] [--pr N]
#   try.sh list
#   try.sh remove NAME...
#   try.sh seeds
#
# A try is ~/Code Foundry Builds/NAME: Start, Stop and Remove.command, the README that says what
# to try, and .try with the build (the cftry tag: a stand-in GitHub, plugin secrets in its home),
# its home, sample projects and stand-in Claude. A make of a NAME that exists replaces its build
# and keeps its data, or with --fresh starts it again. Nothing of a try is in the branch: its
# machinery is this folder, and what is its own (seeds, README) is in its folder.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd -P)
repo=$(cd "$here/../.." && pwd -P)
tries="${CODE_FOUNDRY_TRIES:-$HOME/Code Foundry Builds}"
# In the order they are made: a seed's "# needs:" line names the ones it builds on.
all_seeds="projects prs threads snoozed actions plugin ember"
# Seeds that all leaves out, in the order they come after it.
extra_seeds="dialogs"
# A try that ran in the last days may be in use: it is never offered for removal.
recent_days=3

die() { echo "try: $*" >&2; exit 1; }

info_of() { [ ! -f "$1/.try/info" ] || sed -n "s/^$2=//p" "$1/.try/info" | head -n 1; }

check_name() {
	[[ $1 =~ ^[a-z0-9][a-z0-9-]{0,31}$ ]] || die "a name is lower case letters, digits and -, at most 32: $1"
}

# needs lists seed s and what it needs, needs first.
needs() {
	local s=$1 n
	for n in $(sed -n 's/^# needs: //p' "$here/seeds/$s.sh" 2>/dev/null); do needs "$n"; done
	echo "$s"
}

# resolve orders the seeds asked for, with what they need, as all_seeds does; base first.
resolve() {
	local asked=$1 want="" s
	[ "$asked" = all ] && asked=${all_seeds// /,}
	for s in ${asked//,/ }; do
		[ -f "$here/seeds/$s.sh" ] || die "no seed $s (try.sh seeds lists them)"
		want="$want $(needs "$s" | tr '\n' ' ')"
	done
	echo -n base
	for s in $all_seeds $extra_seeds; do
		case " $want " in *" $s "*) echo -n ",$s" ;; esac
	done
	echo
}

# share makes each program in app a hard link of the same file in another try, when there is one,
# so that what does not change between builds (dictation, ripgrep, fakeclaude) is on disk once.
share() {
	local app=$1 f other
	for f in "$app"/*; do
		for other in "$tries"/*/.try/app/"$(basename "$f")"; do
			[ -f "$other" ] && [ "$(dirname "$other")" != "$app" ] || continue
			if [ "$(stat -f %z "$other")" = "$(stat -f %z "$f")" ] && cmp -s "$other" "$f"; then
				ln -f "$other" "$f"
				break
			fi
		done
	done
}

build() { # app-dir name
	local app=$1 name=$2 ldflags="-s -w ${TRY_LDFLAGS:-}"
	mkdir -p "$app"
	echo "try: building the daemon and CLI (cftry)"
	(cd "$repo" && go build -tags cftry -trimpath -ldflags "$ldflags" -o "$app/code-foundry" ./cmd/code-foundry)
	# Without the commit, so that it is the same file from one commit to the next (share).
	(cd "$repo" && go build -trimpath -ldflags "-s -w" -o "$app/code-foundry-dictate" ./cmd/code-foundry-dictate)
	(cd "$repo" && go build -trimpath -ldflags "-s -w" -o "$app/fakeclaude" ./cmd/fakeclaude)
	# A clone of the cached release: it takes no room of its own.
	cp -c "${RIPGREP_BIN:?the Makefile passes RIPGREP_BIN}" "$app/code-foundry-rg" 2>/dev/null || cp "$RIPGREP_BIN" "$app/code-foundry-rg"
	echo "try: building the window"
	# Its own bundle id: what macOS and WebKit keep for the window goes under it, apart from the
	# app's, and with it when the try is removed (run.sh remove).
	(cd "$repo/gui" && "${WAILS3:-wails3}" build BUNDLE_ID="dev.alexwaumann.codefoundry.try.$name" OUTPUT="bin/try-$name/Code Foundry" >/dev/null)
	mv "$repo/gui/bin/try-$name/Code Foundry" "$app/Code Foundry"
	rmdir "$repo/gui/bin/try-$name"
}

# examples copies the example plugins that a seed of order names on a "# plugins:" line into
# .try/plugins, built: a seed installs them from there.
examples() { # t order
	local t=$1 s p
	for s in ${2//,/ }; do
		for p in $(sed -n 's/^# plugins: //p' "$here/seeds/$s.sh" 2>/dev/null); do
			[ -f "$repo/plugins/examples/$p/plugin.json" ] || die "seed $s names no example plugin $p"
			rm -rf "$t/plugins/$p"
			mkdir -p "$t/plugins/$p"
			(cd "$repo/plugins/examples/$p" && cp -R plugin.json $(ls -d ui skills 2>/dev/null) "$t/plugins/$p/")
			if [ -f "$repo/plugins/examples/$p/main.go" ]; then
				echo "try: building the example plugin $p"
				(cd "$repo" && go build -trimpath -ldflags "-s -w" -o "$t/plugins/$p/bin/$p" "./plugins/examples/$p")
			fi
		done
	done
}

# reset takes away a try's data and what macOS keeps for its window, keeping its build.
reset() {
	local t=$1/.try bundle
	bundle=$(info_of "$1" bundle)
	# The app keeps a saved page's versions read-only (artifact-versions): rm would leave them.
	chmod -R u+w "$t" 2>/dev/null || true
	rm -rf "$t/home" "$t/projects" "$t/remotes" "$t/claude/threads" "$t/claude/config" "$t/gh" "$t/seeded" "$t/started"
	case $bundle in dev.alexwaumann.codefoundry.try.?*)
		defaults delete "$bundle" >/dev/null 2>&1 || true
		rm -rf "$HOME/Library/WebKit/$bundle" "$HOME/Library/Caches/$bundle" "$HOME/Library/HTTPStorages/$bundle" \
			"$HOME/Library/Saved Application State/$bundle.savedState"
		;;
	esac
}

cmd_make() {
	local name="" seeds="" fresh="" claude="" pr="" files=()
	while [ $# -gt 0 ]; do
		case $1 in
		--seed) seeds=$2; shift ;;
		--seed-file) files+=("$(cd "$(dirname "$2")" && pwd -P)/$(basename "$2")"); shift ;;
		--fresh) fresh=1 ;;
		--claude) claude=$2; shift ;;
		--pr) pr=$2; shift ;;
		-*) die "unknown flag $1" ;;
		*) name=$1 ;;
		esac
		shift
	done
	check_name "$name"
	local dir="$tries/$name" new="$tries/.making-$name"
	local t="$dir/.try" f
	[ -z "$claude" ] || [ "$claude" = real ] || die "--claude takes real"
	for f in ${files[@]+"${files[@]}"}; do [ -f "$f" ] || die "no seed file $f"; done
	if [ -z "$seeds" ] && [ -f "$t/info" ]; then seeds=$(info_of "$dir" asked); fi
	seeds=${seeds:-all}
	local order
	order=$(resolve "$seeds")
	for f in ${files[@]+"${files[@]}"}; do order="$order,custom-$(basename "$f" .sh)"; done

	mkdir -p "$tries"
	rm -rf "$new"
	trap 'rm -rf "$new"' EXIT
	build "$new/app" "$name"

	if [ -x "$t/run.sh" ]; then "$t/run.sh" stop; fi
	[ -z "$fresh" ] || [ ! -d "$t" ] || reset "$dir"
	mkdir -p "$t/claude/captures" "$t/seeds" "$t/bin" "$t/plugins"
	rm -rf "$t/app"
	mv "$new/app" "$t/app"
	share "$t/app"

	cp "$here/run.sh" "$here/lib.sh" "$t/"
	cp "$here/standin/"* "$t/bin/"
	rm -f "$t/seeds/"*.sh
	cp "$here/seeds/"*.sh "$t/seeds/"
	for f in ${files[@]+"${files[@]}"}; do cp "$f" "$t/seeds/custom-$(basename "$f")"; done
	cp "$repo/internal/claudestream/testdata/"*.jsonl "$t/claude/captures/"
	# A reply to each message a thread is sent after its capture.
	: >"$t/claude/replies.jsonl"
	for _ in $(seq 20); do cat "$t/claude/captures/text-table.jsonl" >>"$t/claude/replies.jsonl"; done
	rm -rf "$t/plugins/checklist"
	mkdir -p "$t/plugins/checklist"
	cp -R "$repo/plugins/examples/checklist/plugin.json" "$repo/plugins/examples/checklist/ui" "$t/plugins/checklist/"
	examples "$t" "$order"

	local made branch
	made=$(info_of "$dir" made)
	branch=$(git -C "$repo" rev-parse --abbrev-ref HEAD)
	cat >"$t/info" <<-EOF
		name=$name
		branch=$branch
		commit=$(git -C "$repo" rev-parse HEAD)$([ -z "$(git -C "$repo" status --porcelain)" ] || echo -dirty)
		made=${made:-$(date +%s)}
		built=$(date +%s)
		asked=$seeds
		seeds=$order
		bundle=dev.alexwaumann.codefoundry.try.$name
		claude=$claude
		pr=${pr:-$(info_of "$dir" pr)}
		checkout=$repo
	EOF

	mkdir -p "$t/home"
	if [ ! -e "$t/home/settings.toml" ]; then
		{
			echo "[advanced]"
			echo "gh_path = \"$t/bin/gh\""
			[ "$claude" = real ] || echo "claude_path = \"$t/bin/claude\""
		} >"$t/home/settings.toml"
	fi

	for f in Start Stop Remove; do
		local verb
		verb=$(echo "$f" | tr '[:upper:]' '[:lower:]')
		printf '#!/bin/bash\n# %s this try build (its .try/run.sh %s).\nexec "$(dirname "$0")/.try/run.sh" %s\n' "$f" "$verb" "$verb" >"$dir/$f.command"
		chmod +x "$dir/$f.command"
	done
	if [ ! -f "$dir/README.md" ]; then
		cat >"$dir/README.md" <<-EOF
			# $name (try build)

			Built from \`$branch\`. Its own app, home and sample data, beside your Code Foundry: nothing
			here reaches GitHub or spends Claude tokens.

			**Start:** double-click Start.command. **Stop:** Stop.command. **Remove:** Remove.command takes
			the build and everything it keeps on this Mac.

			## What is new

			## What to try
		EOF
	fi
	rm -rf "$new"
	trap - EXIT
	echo "try: $dir"
	offer_removal "$name"
}

# offer_removal names the tries whose pull request is merged and that have not run lately. It
# removes none: the user says which go.
offer_removal() {
	local skip=$1 d n pr slug state started
	local now old=()
	now=$(date +%s)
	for d in "$tries"/*/; do
		d=${d%/}
		n=$(basename "$d")
		[ "$n" != "$skip" ] && [ -f "$d/.try/info" ] || continue
		pr=$(info_of "$d" pr)
		[ -n "$pr" ] || continue
		[ "$("$d/.try/run.sh" status)" = stopped ] || continue
		started=$(cat "$d/.try/started" 2>/dev/null || echo 0)
		[ $((now - started)) -gt $((recent_days * 86400)) ] || continue
		slug=$(git -C "$(info_of "$d" checkout)" remote get-url origin 2>/dev/null | sed -E 's#^.*github\.com[:/]##; s#\.git$##')
		state=$(gh pr view "$pr" --repo "$slug" --json state --jq .state 2>/dev/null || true)
		[ "$state" = MERGED ] && old+=("$n")
	done
	if [ ${#old[@]} -gt 0 ]; then
		echo "try: these tries' pull requests are merged and they have not run for $recent_days days: ${old[*]}"
		echo "try: remove them with: make try-remove NAME='${old[*]}'"
	fi
}

cmd_list() {
	local d n now started running made size
	now=$(date +%s)
	printf '%-24s %7s  %-36s %-8s %-8s %s\n' NAME SIZE BRANCH MADE RAN STATE
	for d in "$tries"/*/; do
		d=${d%/}
		[ -f "$d/.try/info" ] || continue
		n=$(basename "$d")
		made=$(info_of "$d" made)
		started=$(cat "$d/.try/started" 2>/dev/null || true)
		running=$("$d/.try/run.sh" status)
		size=$(du -sh "$d" 2>/dev/null | cut -f1)
		printf '%-24s %7s  %-36s %-8s %-8s %s\n' "$n" "$size" "$(info_of "$d" branch)" "$(age "$now" "$made")" "$(age "$now" "$started")" "$running"
	done
	# du counts a program that tries share (share) once: this is what they take on disk.
	[ -d "$tries" ] && echo "on disk: $(du -sh "$tries" | cut -f1) in $tries"
	return 0
}

age() { # now then
	[ -n "$2" ] || { echo "-"; return; }
	local s=$(($1 - $2))
	if [ $s -lt 3600 ]; then echo "$((s / 60))m"; elif [ $s -lt 86400 ]; then echo "$((s / 3600))h"; else echo "$((s / 86400))d"; fi
}

cmd_remove() {
	local n
	[ $# -gt 0 ] || die "remove which? (try.sh list)"
	for n in "$@"; do
		check_name "$n"
		[ -x "$tries/$n/.try/run.sh" ] || die "no try $n in $tries"
		"$tries/$n/.try/run.sh" remove --yes
	done
}

cmd_seeds() {
	local f
	for f in "$here"/seeds/*.sh; do
		printf '%-10s %s\n' "$(basename "$f" .sh)" "$(sed -n '1s/^# [a-z]*: //p' "$f")"
	done
}

case ${1:-} in
make) shift; cmd_make "$@" ;;
list) cmd_list ;;
remove) shift; cmd_remove "$@" ;;
seeds) cmd_seeds ;;
*) sed -n '2,15s/^# \{0,1\}//p' "$0" >&2; exit 2 ;;
esac
