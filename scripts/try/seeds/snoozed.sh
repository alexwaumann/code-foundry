# snoozed: a thread snoozed until tomorrow and one saved for later.
# needs: projects
once() {
	local id
	claude_next text-table
	id=$(new_thread --project app --name "Look at the flaky test" --prompt "Why is the test flaky?")
	wait_status "$id" attention idle
	cf thread snooze "$id" --at tomorrow >/dev/null
	claude_next text-table
	id=$(new_thread --project docs --name "Ideas for the docs" --prompt "List ideas for the docs")
	wait_status "$id" attention idle
	cf thread snooze "$id" --save >/dev/null
}
