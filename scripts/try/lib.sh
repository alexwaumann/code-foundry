# lib.sh: what a seed (scripts/try/seeds/*.sh, or a try's own) has at hand. run.sh sources it in a
# shell of its own for each seed, with the try's environment: CODE_FOUNDRY_HOME and the rest.
#
# A seed defines `once` (the try's data: made at its first start, kept across starts, made again
# by a fresh rebuild) and/or `start` (what lasts only while the try runs, such as a thread that
# waits for an answer: made at each start, so it looks for what is there first).
#
#   cf ARGS...                    the try's code-foundry
#   sample_repo OWNER/NAME        a git repository at $t/projects/NAME whose origin is the
#                                 stand-in of github.com/OWNER/NAME; prints its path
#   github NAME <<'JSON'          a seed file of the stand-in GitHub (gh.TrySeed in
#                                 internal/store/gh/try.go): read while the try runs, too
#   claude_next CAPTURE...        what the next thread's Claude plays (internal/claudestream/
#                                 testdata/CAPTURE.jsonl, then a reply to each later message)
#   claude_stall CAPTURE          the next thread's Claude works on and on: its first turn
#                                 plays all but its end, at each start of the try
#   new_thread ARGS...            thread.new, after which the next thread's capture has been
#                                 taken; prints the thread's id
#   thread_id NAME                the id of the thread named NAME, if there is one
#   wait_status ID STATUS...      until the thread has one of the statuses (thread.list --status)

# shellcheck disable=SC2154 # t, name: run.sh's.

cf() { "$t/app/code-foundry" "$@"; }

sample_repo() {
	local owner=${1%%/*} repo=${1#*/}
	local path="$t/projects/$repo" bare="$t/remotes/$owner/$repo.git"
	if [ ! -d "$path/.git" ]; then
		mkdir -p "$path" "$(dirname "$bare")"
		git init -q -b main "$path"
		git -C "$path" config user.name "Sample User"
		git -C "$path" config user.email "sample@example.invalid"
		git -C "$path" config commit.gpgsign false
		git init -q --bare -b main "$bare"
		git -C "$path" remote add origin "https://github.com/$owner/$repo.git"
		# git-remote-standin (the try's bin) takes it to the bare one in .try/remotes.
		git -C "$path" config remote.origin.vcs standin
	fi
	echo "$path"
}

# commit makes a commit of what is staged in repo, a minute after its last one.
commit() { # repo message
	git -C "$1" add -A
	git -C "$1" commit -q -m "$2"
}

github() {
	mkdir -p "$CODE_FOUNDRY_HOME/try-github"
	cat >"$CODE_FOUNDRY_HOME/try-github/$1.json.tmp"
	mv "$CODE_FOUNDRY_HOME/try-github/$1.json.tmp" "$CODE_FOUNDRY_HOME/try-github/$1.json"
}

claude_next() {
	local c
	: >"$t/claude/next.jsonl.tmp"
	for c in "$@"; do cat "$t/claude/captures/$c.jsonl" >>"$t/claude/next.jsonl.tmp"; done
	cat "$t/claude/replies.jsonl" >>"$t/claude/next.jsonl.tmp"
	mv "$t/claude/next.jsonl.tmp" "$t/claude/next.jsonl"
}

claude_stall() {
	claude_next "$@"
	: >"$t/claude/next.stall"
}

new_thread() {
	local id i
	# Its warnings (another thread is open in the same checkout) are what a seed means to make.
	id=$(cf thread new --focus=false --json "$@" 2> >(grep -v '^warning: ' >&2) | /usr/bin/jq -r '.thread.id // empty')
	[ -n "$id" ] || { echo "thread.new $* made no thread" >&2; return 1; }
	# Its Claude takes next.jsonl as it starts: the next thread's must wait until then.
	for ((i = 0; i < 100; i++)); do [ -e "$t/claude/next.jsonl" ] || [ -e "$t/claude/next.stall" ] || break; sleep 0.1; done
	echo "$id"
}

thread_id() {
	cf thread list --all --limit 500 --json | /usr/bin/jq -r --arg n "$1" '[.items[] | select(.name == $n) | .id][0] // empty'
}

wait_status() {
	local id=$1 i s
	shift
	for ((i = 0; i < 150; i++)); do
		s=$(cf thread list "$id" --json | /usr/bin/jq -r '.items[0].status // empty')
		case " $* " in *" $s "*) return 0 ;; esac
		sleep 0.2
	done
	echo "thread $id is not $* after 30 s (it is ${s:-gone})" >&2
	return 1
}
