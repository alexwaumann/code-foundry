# threads: threads whose Claude is a stand-in that plays a capture (no tokens): one that has
# finished with a reply, one that ran agents, one that waits for a permission and one that asks
# a question. The last two wait again at each start, as a Claude process ends with the try.
# needs: projects
once() {
	local id
	claude_next text-table
	id=$(new_thread --project app --name "Summarise the README" --prompt "Summarise the README in a table")
	wait_status "$id" attention idle
	claude_next agents
	id=$(new_thread --project app --name "Look around the code" --prompt "Look around the code with a few agents")
	wait_status "$id" attention idle
	claude_next write-allow
	new_thread --project app --name "Write the config file" --prompt "Write a config file" >/dev/null
	claude_next ask
	new_thread --project docs --name "Pick a layout for the docs" --prompt "Ask me which layout the docs should have" >/dev/null
}

# start asks again where the try's last run left a thread that waited.
start() {
	local n id
	for n in "Write the config file" "Pick a layout for the docs"; do
		id=$(thread_id "$n")
		[ -n "$id" ] || continue
		waiting "$id" && continue
		cf thread send --thread "$id" "Go on" >/dev/null
	done
	for n in "Write the config file" "Pick a layout for the docs"; do
		id=$(thread_id "$n")
		[ -z "$id" ] || wait_needs "$id"
	done
	return 0
}

# waiting says whether the thread waits for the user's answer now: a permission or a question.
waiting() {
	case $(cf thread list "$1" --json | /usr/bin/jq -r '.items[0].needs // empty') in permission | question) return 0 ;; esac
	return 1
}

wait_needs() {
	local i
	for ((i = 0; i < 150; i++)); do waiting "$1" && return 0; sleep 0.2; done
	echo "thread $1 does not wait for an answer after 30 s" >&2
	return 1
}
