# projects: two sample projects, app and docs, whose GitHub is the stand-in's sample/app and
# sample/docs. app has branches for the prs seed's pull requests and a worktree with changes
# that are not committed.
once() {
	local app docs wt
	app=$(sample_repo sample/app)
	mkdir -p "$app/src"
	printf '# Sample app\n\nA small app to try Code Foundry on.\n' >"$app/README.md"
	printf 'package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("hello")\n}\n' >"$app/src/main.go"
	commit "$app" "Start the app"
	printf 'export function filter(items: string[], text: string) {\n  return items.filter((i) => i.includes(text));\n}\n' >"$app/src/sidebar.ts"
	commit "$app" "Filter the sidebar"
	git -C "$app" push -q origin main
	branch "$app" feat/sidebar-filter src/sidebar.ts "export const keepFilter = true;"
	branch "$app" fix/pane-resize src/pane.ts "export const minWidth = 240;"
	branch "$app" feat/dialog-name src/dialog.ts "export const showName = true;"
	branch "$app" feat/onboarding src/onboarding.ts "export const steps = 3;"
	branch "$app" fix/flaky-test src/flaky.test.ts "test.skip('flaky');"

	docs=$(sample_repo sample/docs)
	printf '# Docs\n\nHow the sample app works.\n' >"$docs/README.md"
	commit "$docs" "Start the docs"
	git -C "$docs" push -q origin main
	branch "$docs" docs/dialogs dialogs.md "Dialogs take the keyboard."

	cf project add "$app" >/dev/null
	cf project add "$docs" >/dev/null
	wt=$(cf worktree new feat/sidebar-filter --project app --json | /usr/bin/jq -r '.path // .worktree.path // empty')
	if [ -n "$wt" ]; then
		printf '\nexport const debounceMs = 150;\n' >>"$wt/src/sidebar.ts"
		printf 'A note that is not committed yet.\n' >"$wt/NOTES.md"
	fi
}

# branch pushes a branch of repo with one commit that writes text to file.
branch() { # repo branch file text
	git -C "$1" switch -q -c "$2"
	printf '%s\n' "$4" >"$1/$3"
	commit "$1" "Work on $2"
	git -C "$1" push -q origin "$2"
	git -C "$1" switch -q main
}
