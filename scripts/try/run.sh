#!/bin/bash
# run.sh: one try build's start, stop and removal (scripts/try/try.sh makes the build). Each try
# has its own copy in <try>/.try/run.sh, so that it works without the checkout it was made from,
# and Start, Stop and Remove.command beside it call it.
#
#   run.sh start [--hidden] [--origins PORT]   the daemon, the seeds on its first start, the window
#   run.sh stop                                 what it started, by pid; also after a crash
#   run.sh status                               running or not, one line
#   run.sh remove [--yes]                       stop, then delete the try and all it left on this Mac
#   run.sh cf ARGS...                           the try's own code-foundry, aimed at its daemon
#   run.sh seed NAME|FILE...                    run seeds on a try that runs (scripts/try/seeds)
#
# --hidden starts no window: the maker's own steps. --origins also lets a browser page on that
# loopback port call the daemon (`daemon --dev`), for scripts/drive.sh try.
#
# Nothing here touches the user's app: the try's home, Claude config and GitHub are its own
# (.try/home, .try/claude, the stand-in GitHub of the cftry build), its window has a bundle id of
# its own (info: bundle), and a process is stopped only by a pid whose program is in this folder.
set -uo pipefail

t=$(cd "$(dirname "$0")" && pwd -P) # <try>/.try
dir=$(dirname "$t")
name=$(basename "$dir")
app="$t/app"
state="$t/state"

# Every verb acts on the folder this script lies in, and remove deletes it: run from anywhere but a
# try's .try (scripts/try in the checkout, a copy put elsewhere) it would take that folder instead.
# A try's .try holds the info that try.sh wrote, with the folder's own name in it.
case ${1:-} in "" | -h | --help) ;; *)
	if [ "$(basename "$t")" != .try ] || [ ! -f "$t/info" ] ||
		[ "$(sed -n 's/^name=//p' "$t/info" | head -n 1)" != "$name" ]; then
		echo "run.sh: $t is not a try build's .try folder (one with an info file naming $name); nothing done" >&2
		exit 2
	fi
	;;
esac

# What aims a CLI at a running daemon, or says that it runs in a thread, would point the try at
# the user's daemon or at the thread that made it (paths.ThreadVars and the rest of the app's).
unset CODE_FOUNDRY_ENDPOINT CODE_FOUNDRY_TOKEN CODE_FOUNDRY_THREAD CODE_FOUNDRY_PAGES CODE_FOUNDRY_WORKTREE \
	CODE_FOUNDRY_PROJECT_ROOT CODE_FOUNDRY_PLUGIN CODE_FOUNDRY_PLUGIN_DIR CODE_FOUNDRY_PLUGIN_DATA \
	CODE_FOUNDRY_BIN CODE_FOUNDRY_DEV_ORIGINS
export CODE_FOUNDRY_HOME="$t/home"
# The try's stand-ins first: git-remote-standin (the sample projects' GitHub remotes).
export PATH="$t/bin:$PATH"
# Should anything run the real gh all the same, it has no login.
export GH_CONFIG_DIR="$t/gh" GH_TOKEN="" GITHUB_TOKEN=""
info() { [ ! -f "$t/info" ] || sed -n "s/^$1=//p" "$t/info" | head -n 1; }
# Claude's config (skills, transcripts) is the try's, unless the try runs the real Claude.
[ "$(info claude)" = real ] || export CLAUDE_CONFIG_DIR="$t/claude/config"

cf() { "$app/code-foundry" "$@"; }

# pid_of_ours prints pid when its program is inside this try's folder.
pid_of_ours() {
	local comm
	comm=$(ps -o comm= -p "$1" 2>/dev/null) || return 1
	case $comm in "$t"/*) echo "$1" ;; *) return 1 ;; esac
}

daemon_pid() {
	[ -s "$CODE_FOUNDRY_HOME/daemon.lock" ] || return 1
	pid_of_ours "$(tr -dc '0-9' <"$CODE_FOUNDRY_HOME/daemon.lock")"
}

# window_pid is the try's window: the GUI that holds this home's gui.log open.
window_pid() {
	local p
	for p in $(lsof -t "$CODE_FOUNDRY_HOME/logs/gui.log" 2>/dev/null); do
		[ "$(ps -o comm= -p "$p" 2>/dev/null)" = "$app/Code Foundry" ] && { echo "$p"; return 0; }
	done
	return 1
}

wait_for() { # file seconds
	local i
	for ((i = 0; i < $2 * 5; i++)); do [ -s "$1" ] && return 0; sleep 0.2; done
	return 1
}

start_daemon() {
	local origins=$1
	if daemon_pid >/dev/null; then return 0; fi
	rm -f "$CODE_FOUNDRY_HOME/daemon.port" "$CODE_FOUNDRY_HOME/daemon.token"
	if [ -n "$origins" ]; then
		# A browser page on that port may call it: the Vite server of scripts/drive.sh try.
		CODE_FOUNDRY_DEV_ORIGINS=$origins nohup "$app/code-foundry" daemon --dev >"$t/daemon-dev.log" 2>&1 &
	else
		cf daemon start >/dev/null || return 1
	fi
	wait_for "$CODE_FOUNDRY_HOME/daemon.token" 30 || { echo "$name: the daemon did not start; see $CODE_FOUNDRY_HOME/logs" >&2; return 1; }
}

# seed runs the seeds named, each in a shell of its own with scripts/try/lib.sh: phase once (the
# try's data, at its first start) or start (what lasts only while it runs, at each start).
seed() {
	local phase=$1 s
	shift
	for s in "$@"; do
		local file=$s
		case $s in */*) ;; *) file="$t/seeds/$s.sh" ;; esac
		[ -f "$file" ] || { echo "$name: no seed $s" >&2; return 1; }
		# A process of its own: set -e holds in it, as it would not in a subshell whose status is
		# tested (bash ignores set -e there), and a seed's functions stay its own.
		"$t/run.sh" _seed "$phase" "$file" || { echo "$name: seed $s failed ($phase)" >&2; return 1; }
	done
}

seeds() { info seeds | tr ',' ' '; }

run_start() {
	# A seed that started its try would start its seeds again, and so on.
	[ -z "${TRY_SEEDING:-}" ] || { echo "$name: a seed cannot start its try" >&2; return 1; }
	local hidden="" origins=""
	while [ $# -gt 0 ]; do
		case $1 in
		--hidden) hidden=1 ;;
		--origins) origins=$2; hidden=1; shift ;;
		*) echo "usage: run.sh start [--hidden] [--origins PORT]" >&2; return 2 ;;
		esac
		shift
	done
	mkdir -p "$CODE_FOUNDRY_HOME" "$t/gh"
	start_daemon "$origins" || return 1
	date +%s >"$t/started"
	# A seed's data is made once: seeded lists the seeds that made theirs, so that a rebuild that
	# asks for another seed adds its data to what is there.
	local s
	for s in $(seeds); do
		grep -qx "$s" "$t/seeded" 2>/dev/null && continue
		seed once "$s" || return 1
		echo "$s" >>"$t/seeded"
	done
	# shellcheck disable=SC2046
	seed start $(seeds) || return 1
	if [ -n "$hidden" ]; then
		echo "$name: running without a window (stop: $t/run.sh stop)"
		return 0
	fi
	window_pid >/dev/null || cf gui >/dev/null || return 1
	local i
	for ((i = 0; i < 100; i++)); do
		if window_pid >/dev/null; then echo "$name: started"; return 0; fi
		sleep 0.2
	done
	echo "$name: the window did not come up within 20 s; Stop.command still stops the rest" >&2
	return 1
}

stop_pid() { # pid what
	kill "$1" 2>/dev/null || return 0
	local i
	for ((i = 0; i < 50; i++)); do kill -0 "$1" 2>/dev/null || return 0; sleep 0.2; done
	echo "$name: $2 (pid $1) did not stop within 10 s; stopping it" >&2
	kill -9 "$1" 2>/dev/null
}

run_stop() {
	local p
	if p=$(window_pid); then stop_pid "$p" window; fi
	if p=$(daemon_pid); then stop_pid "$p" daemon; fi
	# After a crash the daemon is gone but what it started may not be: any process whose program
	# is in this folder (fakeclaude, a plugin, a dev daemon) is this try's.
	for p in $(ps -axo pid=,comm= | awk -v t="$t/" 'index($0, t) { print $1 }'); do
		p=$(pid_of_ours "$p") && stop_pid "$p" "$(ps -o comm= -p "$p" | sed "s|^$t/||")"
	done
	rm -f "$state"
	return 0
}

run_status() {
	if daemon_pid >/dev/null; then
		if window_pid >/dev/null; then echo running; else echo "running, no window"; fi
	else
		echo stopped
	fi
}

# remove deletes the try and what macOS and WebKit keep for its window, which are all under its
# own bundle id: no Keychain item (a try keeps plugin secrets in its home) or login item is ever
# made.
run_remove() {
	if [ "${1:-}" != --yes ]; then
		printf 'Remove the try build "%s" and everything it keeps? [y/N] ' "$name"
		read -r answer
		case $answer in y | Y | yes) ;; *) echo "kept"; return 1 ;; esac
	fi
	run_stop
	local bundle lib
	bundle=$(info bundle)
	case $bundle in dev.alexwaumann.codefoundry.try.?*) ;; *) bundle="" ;; esac
	if [ -n "$bundle" ]; then
		defaults delete "$bundle" >/dev/null 2>&1
		for lib in "WebKit/$bundle" "Caches/$bundle" "HTTPStorages/$bundle" "HTTPStorages/$bundle.binarycookies" \
			"Preferences/$bundle.plist" "Saved Application State/$bundle.savedState"; do
			rm -rf "${HOME:?}/Library/$lib"
		done
		# The microphone's answer, if the window was given one.
		tccutil reset All "$bundle" >/dev/null 2>&1
	fi
	# The app keeps a saved page's versions read-only (artifact-versions): rm would leave them.
	chmod -R u+w "${dir:?}" 2>/dev/null
	rm -rf "${dir:?}"
	# The folder of all tries goes with the last one.
	rmdir "$(dirname "$dir")" 2>/dev/null
	echo "$name: removed"
}

case ${1:-} in
start) shift; run_start "$@" ;;
stop) run_stop ;;
status) run_status ;;
remove) shift; run_remove "$@" ;;
cf) shift; cf "$@" ;;
seed) shift; seed once "$@" && seed start "$@" ;;
_seed)
	set -eo pipefail
	export TRY_SEEDING=1
	# Only the seed's own once and start: none of this script's functions has either name.
	unset -f once start
	# shellcheck source=lib.sh
	. "$t/lib.sh"
	# shellcheck disable=SC1090
	. "$3"
	if declare -F "$2" >/dev/null; then "$2"; fi
	;;
*)
	sed -n '2,13s/^# \{0,1\}//p' "$0" >&2
	exit 2
	;;
esac
