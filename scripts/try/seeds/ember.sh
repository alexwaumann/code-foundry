# ember: Ember on, with two facts it keeps and two tasks on its board.
once() {
	cf settings set ember.enabled true >/dev/null
	cf ember memory add "Prefers short answers with a table" --kind personal >/dev/null
	cf ember memory add "The sample app's sidebar is being reworked" --kind project --project app >/dev/null
	cf ember task add "Review the sidebar filter" --detail "Pull request #142 in sample/app" >/dev/null
	cf ember task add "Fix the flaky test" --state doing >/dev/null
}
