# dialogs: what puts each of the app's dialogs within reach (not in all: it is busy). Worktrees
# to clean up and to remove; a workspace of both projects; a project of the app's own to publish
# or delete; organizations to publish in, one that allows internal repositories; repositories to
# clone; pull requests that are blocked, refused, behind or stacked; a thread with threads under
# it, one in two projects, one without a project, one that failed, one that works on, one that
# works for Ember (Reset Ember waits for it) and one that asks to run a command; a setup action
# that fails; plugins with a secret, a skill and an update; a theme pair; a second space, memory,
# a saved page and a terminal that runs.
# needs: projects prs threads snoozed actions plugin ember
# plugins: hello
once() {
	local app docs wt id lead i
	app=$(sample_repo sample/app)
	docs=$(sample_repo sample/docs)

	cf space new --name Review --focus=false >/dev/null
	cf workspace new "App and docs" --projects app --projects docs >/dev/null
	cf project new notes >/dev/null
	cf memory add "Open pull requests as drafts" >/dev/null
	cf memory add "Answer with a short table where one fits" >/dev/null

	# Worktrees: one whose work is merged (Clean up), one clean and pushed, and the projects seed's
	# with uncommitted files (Remove a worktree, both ways).
	wt=$(worktree app perf/start)
	printf 'export const lazy = true;\n' >"$wt/src/start.ts"
	commit "$wt" "Start lazily"
	git -C "$wt" push -q origin perf/start
	git -C "$app" merge -q --no-ff -m "Merge perf/start" perf/start
	git -C "$app" push -q origin main
	wt=$(worktree app fix/pane-resize)

	# GitHub: where a new project is published (sample has an app already: publishing "app"
	# there is refused), what the GitHub tab finds and clones, and the merge dialog's cases.
	remote sample/cli "The sample app's command line"
	remote acme/handbook "How acme works"
	github dialogs <<'JSON'
{
  "orgs": [
    {"login": "acme", "allows": ["public", "internal", "private"]},
    {"login": "sample"},
    {"login": "archive-team", "closed": true}
  ],
  "repos": [
    {"slug": "sample/cli", "description": "The sample app's command line"},
    {"slug": "acme/handbook", "description": "How acme works", "visibility": "internal"}
  ],
  "pulls": [
    {"repo": "sample/app", "number": 147, "title": "Rename the settings file", "head": "feat/settings-name",
     "review": "approved", "merge": "blocked", "ago": "4h", "size": [20, 20, 2]},
    {"repo": "sample/app", "number": 148, "title": "Drop the old config reader", "head": "chore/old-config",
     "review": "approved", "refuse": "Commits must have verified signatures.", "ago": "6h", "size": [0, 120, 3]},
    {"repo": "sample/app", "number": 149, "title": "Cache the sidebar's counts", "head": "perf/sidebar-counts",
     "review": "approved", "checks": "pending", "merge": "behind", "ago": "20m", "size": [64, 8, 2]},
    {"repo": "sample/app", "number": 150, "title": "Filter by label too", "head": "feat/label-filter", "base": "feat/sidebar-filter",
     "review": "approved", "ago": "1h", "size": [45, 3, 2]}
  ]
}
JSON

	# Threads: a lead with threads under it, one in both projects, one whose Claude failed and
	# one that works on (Archive asks then).
	claude_next text-table
	lead=$(new_thread --project app --name "Plan the sidebar rework" --prompt "Plan the sidebar rework")
	wait_status "$lead" attention idle
	for i in 1 2 3; do
		claude_next text-table
		id=$(new_thread --project app --created-by "$lead" --name "Sidebar step $i" --prompt "Do step $i of the plan")
		wait_status "$id" attention idle
	done
	claude_next text-table
	id=$(new_thread --projects app --projects docs --name "Document the sidebar" --prompt "Write the docs for the sidebar")
	wait_status "$id" attention idle
	claude_next api-error
	id=$(new_thread --project docs --name "Check the links" --prompt "Check every link in the docs")
	wait_status "$id" attention idle error
	claude_stall text-table
	new_thread --project docs --name "Index the docs" --prompt "Build an index of the docs" >/dev/null
	claude_next text-table
	id=$(new_thread --no-project --name "Sketch a release note" --prompt "Sketch a release note")
	wait_status "$id" attention idle
	claude_next bash
	new_thread --project app --name "Count the lines" --prompt "Count the lines of the app" >/dev/null
	# Ember's worker, which works on: Reset Ember says that Ember is still working until it stops.
	claude_stall text-table
	new_thread --project docs --created-by "$(thread_id Ember)" --name "Gather the release notes" \
		--prompt "Gather the release notes" >/dev/null

	# A setup action that fails: it runs when a thread starts in a new worktree of app.
	cf action add "Install deps" --project app --icon configure --mode background --on-worktree-create \
		--command 'echo "Installing 12 packages"; sleep 4; echo "error: sample-ui@2 is not in the registry" >&2; exit 1' >/dev/null

	# Plugins: Hello (a skill, a word kept as its secret), and Radar from a release, not enabled
	# yet (Enable asks), whose newer release is an update.
	cf plugin install "$t/plugins/hello" --enable --yes --follow=false >/dev/null
	running hello
	cf plugin.hello.remember harbor >/dev/null
	release sample/radar 0.1.0
	release sample/radar 0.2.0
	cf plugin install sample/radar@v0.1.0 --yes >/dev/null

	# A theme pair of the user's own (Save, Delete, leaving the editor with changes).
	theme harbor-dark "Harbor Dark" dark harbor-light "#0e1620" "#15202c" "#d8e2ec" "#4fa3d1"
	theme harbor-light "Harbor Light" light harbor-dark "#e4ebf1" "#f6f9fb" "#1d2a36" "#1f6f9c"

	# A page kept in the library (Delete an artifact; Export over a file that exists).
	mkdir -p "$t/pages"
	printf '<!doctype html><title>Sidebar plan</title><h1>Sidebar plan</h1><p>Three steps.</p>\n' >"$t/pages/sidebar-plan.html"
	cf artifact save --path "$t/pages/sidebar-plan.html" --yes >/dev/null
}

# start puts back what lasts only while the try runs: a terminal with a command running in it
# (Close tabs asks), the thread that works on, and the one that asks to run a command.
start() {
	local id
	# One, also when the try is started again while it runs. After a stop, the app gives it back
	# as a fresh shell in its folder: the command runs there again rather than in a second tab.
	if [ "$(cf terminal list --json | /usr/bin/jq '[.items[] | select(.busy)] | length')" = 0 ]; then
		id=$(cf terminal list --json | /usr/bin/jq -r --arg d "$(sample_repo sample/app)" 'first(.items[] | select(.cwd == $d) | .id) // empty')
		if [ -n "$id" ]; then
			cf terminal send "$id" --run "tail -f README.md" >/dev/null
		else
			cf terminal new --cwd "$(sample_repo sample/app)" --run "tail -f README.md" --focus=false >/dev/null
		fi
	fi
	for n in "Index the docs" "Gather the release notes"; do
		id=$(thread_id "$n")
		[ -z "$id" ] || [ "$(cf thread list "$id" --json | /usr/bin/jq -r '.items[0].status')" = busy ] ||
			cf thread send --thread "$id" "Go on" >/dev/null
	done
	id=$(thread_id "Count the lines")
	if [ -n "$id" ] && [ "$(cf thread list "$id" --json | /usr/bin/jq -r '.items[0].needs // empty')" != permission ]; then
		cf thread send --thread "$id" "Go on" >/dev/null
	fi
}

# running waits until the plugin has started.
running() { # plugin
	local i
	for ((i = 0; i < 100; i++)); do
		[ "$(cf plugin list --json | /usr/bin/jq -r --arg p "$1" '.items[] | select(.name == $p) | .state')" = running ] && return 0
		sleep 0.2
	done
	echo "plugin $1 has not started after 20 s" >&2
	return 1
}

# worktree makes a worktree of project on branch (new or not) and prints its path.
worktree() { # project branch
	cf worktree new "$2" --project "$1" --json | /usr/bin/jq -r '.path // .worktree.path // empty'
}

# remote makes OWNER/NAME on the stand-in GitHub with a README, to clone.
remote() { # slug description
	local bare="$t/remotes/$1.git" tmp
	[ ! -d "$bare" ] || return 0
	tmp=$(mktemp -d)
	git init -q -b main "$tmp"
	printf '# %s\n\n%s.\n' "${1#*/}" "$2" >"$tmp/README.md"
	git -C "$tmp" add README.md
	git -C "$tmp" -c user.name="Sample User" -c user.email=sample@example.invalid -c commit.gpgsign=false commit -q -m "Start"
	mkdir -p "$(dirname "$bare")"
	git clone -q --bare "$tmp" "$bare"
	rm -rf "$tmp"
}

# release publishes the example Checklist as plugin NAME at version on the stand-in GitHub's
# releases of slug (scripts/try/standin/gh: release view and download).
release() { # slug version
	local name=${1#*/} dir="$t/releases/$1/v$2" arch pkg
	arch=$(uname -m)
	[ "$arch" != x86_64 ] || arch=amd64
	pkg=$(mktemp -d)
	cp -R "$t/plugins/checklist/ui" "$pkg/"
	/usr/bin/jq --arg n "$name" --arg v "$2" '.name = $n | .displayName = (($n[:1] | ascii_upcase) + $n[1:]) | .version = $v
		| .description = "A list of what to look at in a release."' "$t/plugins/checklist/plugin.json" >"$pkg/plugin.json"
	mkdir -p "$dir"
	# Without the AppleDouble files of macOS tar, which a package refuses.
	COPYFILE_DISABLE=1 tar -C "$pkg" -czf "$dir/$name-$2-darwin-$arch.tar.gz" plugin.json ui
	(cd "$dir" && shasum -a 256 "$name-$2-darwin-$arch.tar.gz" >checksums.txt)
	rm -rf "$pkg"
}

theme() { # id name scheme pair canvas surface text accent
	cf theme save --data "{\"id\": \"$1\", \"name\": \"$2\", \"scheme\": \"$3\", \"pair\": \"$4\", \"base\": {
		\"canvas\": \"$5\", \"surface\": \"$6\", \"text\": \"$7\", \"accent\": \"$8\",
		\"success\": \"#3f8f52\", \"warning\": \"#b7832a\", \"error\": \"#c0504e\", \"info\": \"#2f86b8\", \"highlight\": \"#8a63b8\",
		\"terminal\": {\"foreground\": \"$7\", \"ansi\": [\"#1b2430\", \"#c0504e\", \"#3f8f52\", \"#b7832a\", \"#2f86b8\", \"#8a63b8\",
		\"#2f9a8f\", \"#c9d3dd\", \"#56636f\", \"#e07a78\", \"#7cc68a\", \"#e8bb62\", \"#73b9e0\", \"#bd9be0\", \"#6fcdc2\", \"#eef3f7\"]}}}" >/dev/null
}
