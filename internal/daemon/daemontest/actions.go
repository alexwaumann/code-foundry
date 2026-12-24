package daemontest

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/skill/marketplace/marketplacetest"
)

// step is something that a story needs and that is not the action to check.
type step func(t *testing.T, w *world)

type steps []step

// ids are the names that the actions of a story have for what one of them made, each with the
// path to its id in the result.
type ids map[string]string

// Args are an action's arguments. A "$name" in them is an id that an action before made.
type Args map[string]any

// Action is one action in the table: how it is run, and what it changes.
type Action struct {
	Name string
	Args Args
	// User: the user does it, in the app or with the CLI: only the user may, or a page would be
	// asked first (a command that runs something, internal/command/asks.go).
	User bool
	// As: the Claude of that thread runs it ("$lead"), or the one of the agent search
	// ("search"), with its own credential.
	As string
	// Asks: the call of that thread waits for the user's yes, so what it changes is the queue's
	// (internal/store/request) and not what pageapi says of the action.
	Asks bool
	// Before is what has to be there first.
	Before steps
	// Meanwhile is what somebody else does right before it, of which nothing may have told the
	// page: the action has to.
	Meanwhile steps
	// Makes are the ids in its result, by the name that others use and the path in the result.
	Makes ids
	// Changes are the resources that show something else by the time that it resolves, with
	// spaces between them.
	Changes string
	// Later are those that work after the reply changes, the first time or once more.
	Later string
	// Until is when that work is over: "thread.get {…} has text", each, or "has another text" if
	// it may have that text already. One that is there before the action, of a resource that the
	// action has not changed by its reply, waits for nothing and is refused.
	Until []string
}

// watched is what the page watches, each as soon as there is what it names.
var watched = []string{
	`action.get {"id":"$action"}`,
	`action.last {"project":"$project"}`,
	`action.list {"project":"$project"}`,
	`action.run.get {"id":"$run"}`,
	`action.run.output {"id":"$run"}`,
	`action.runs {"project":"$project"}`,
	`artifact.list`,
	`backdrop.list`,
	`daemon.capabilities`,
	`dictation.status`,
	`ember.archive.list`,
	`ember.board`,
	`ember.followup.list`,
	`ember.memory.list`,
	`ember.request.list`,
	`ember.request.messages`,
	`ember.status`,
	`ember.task.get {"id":"$task"}`,
	`ember.task.versions {"id":"$task"}`,
	`file.stat {"path":"$file"}`,
	`git.changes {"project":"$project","worktree":"$worktree"}`,
	`git.operation.get {"id":"$operation"}`,
	`git.operation.output {"id":"$operation"}`,
	`git.operations {"project":"$project"}`,
	`git.refs {"project":"$project"}`,
	`git.worktree {"project":"$project","worktree":"$worktree"}`,
	`git.worktrees {"project":"$project"}`,
	`memory.get`,
	`notification.get {"id":"$notification"}`,
	`notification.list {"closed":50}`,
	`plugin.browse`,
	`plugin.environment`,
	`plugin.get {"name":"$plugin"}`,
	`plugin.installs`,
	`plugin.list`,
	`plugin.logs {"name":"$plugin"}`,
	`plugin.menu {"thread":"$thread"}`,
	`plugin.menu {"repo":"o/web","number":$pr}`,
	`pr.branch {"repo":"o/web","branch":"$branch"}`,
	`pr.checks {"repo":"o/web","number":$pr}`,
	`pr.dashboard {"projects":true}`,
	`pr.detail {"repo":"o/web","number":$pr}`,
	`pr.reviewers {"repo":"o/web","number":$pr}`,
	`pr.get {"repo":"o/web","number":$pr}`,
	`pr.viewer`,
	`project.get {"id":"$project"}`,
	`project.list`,
	`repo.activity {"repo":"o/web"}`,
	`request.list`,
	`search.get {"id":"$search"}`,
	`search.recent`,
	`settings.file`,
	`settings.get`,
	`settings.schema`,
	`skill.installed`,
	`skill.registries`,
	`skill.search {"query":"haiku"}`,
	`terminal.get {"id":"$terminal"}`,
	`terminal.list`,
	`terminal.text {"id":"$terminal"}`,
	`theme.check {"id":"$theme"}`,
	`theme.get {"id":"$theme"}`,
	`theme.list`,
	`thread.agents {"id":"$thread"}`,
	`thread.checkouts {"id":"$thread"}`,
	`thread.commands {"id":"$thread"}`,
	`thread.get {"id":"$thread"}`,
	`thread.list`,
	`thread.mcp {"id":"$thread"}`,
	`thread.pending {"id":"$thread"}`,
	`thread.removed`,
	`thread.subscriptions {"id":"$thread"}`,
	`thread.transcript {"id":"$thread"}`,
	`thread.usage {"id":"$thread"}`,
	// The thread that another one works for.
	`thread.get {"id":"$lead"}`,
	`thread.pending {"id":"$lead"}`,
	`thread.subscriptions {"id":"$lead"}`,
	`thread.transcript {"id":"$lead"}`,
	`thread.transcript {"id":"$ember"}`,
	// A thread that is being set up. Its thread.mcp is not here: a read of it waits until
	// Claude has started.
	`thread.checkouts {"id":"$setup"}`,
	`thread.get {"id":"$setup"}`,
	`thread.pending {"id":"$setup"}`,
	`thread.subscriptions {"id":"$setup"}`,
	`thread.transcript {"id":"$setup"}`,
	`thread.usage {"id":"$setup"}`,
	`update.get`,
	`workspace.get {"id":"$workspace"}`,
	`workspace.list`,
}

// look has the daemon look at what a step did by hand in a checkout, which it would hear of
// from the file system at some time.
var look = with("project.refresh", nil, nil)

func git(dir string, args ...string) step {
	return func(t *testing.T, w *world) { t.Helper(); w.Git(t, dir, args...) }
}

func file(name, text string) step {
	return func(t *testing.T, w *world) { t.Helper(); w.Write(t, name, text, 0o600) }
}

// commitIn makes a commit in the checkout that an action made.
func commitIn(id, message string) step {
	return func(t *testing.T, w *world) {
		t.Helper()
		dir, err := filepath.Rel(w.Root, w.ids[id])
		if err != nil {
			t.Fatal(err)
		}
		w.Git(t, dir, "commit", "-q", "--allow-empty", "-m", message)
	}
}

// with runs a command that is not the one to check, and takes ids from its result as Makes does.
func with(name string, args Args, makes ids) step {
	return func(t *testing.T, w *world) {
		t.Helper()
		result := w.command(t, true, name, w.args(t, args))
		for id, path := range makes {
			w.ids[id] = at(t, result, path)
		}
	}
}

// read takes an id from where a page reads it.
func read(id, resource, path string) step {
	return with("data.read", Args{"resource": resource}, ids{id: path})
}

// wait waits until the page shows it: see Action.Until.
func wait(until string) step {
	return func(t *testing.T, w *world) { t.Helper(); w.open(t); w.comes(t, until, nil) }
}

func folder(id, name string) step {
	return func(_ *testing.T, w *world) { w.ids[id] = w.Root + "/" + name }
}

// claude is what the Claude of the threads that start from now on says: captures of
// internal/claudestream/testdata, none for one that never answers.
func claude(captures ...string) step {
	return func(t *testing.T, w *world) {
		t.Helper()
		var text []byte
		for _, capture := range captures {
			b, err := os.ReadFile(filepath.Join(testdata, capture))
			if err != nil {
				t.Fatal(err)
			}
			text = append(text, b...)
		}
		w.Write(t, "fake/turns.jsonl", string(text), 0o600)
	}
}

// keeps has the next thread's conversation kept, with what it used.
var keeps = file("fake/keeps", "")

const (
	finished  = `thread.get {"id":"$thread"} has "statusReason":"finished"`
	idle      = `thread.get {"id":"$thread"} has "status":"idle"`
	saved     = `thread.usage {"id":"$thread"} has 777`
	regrouped = `thread.transcript {"id":"$thread"} has another Restarted Claude with the new project list`
	rethinks  = `thread.transcript {"id":"$thread"} has another Set reasoning to`
	restarted = `thread.transcript {"id":"$thread"} has another "Restarted Claude"`
	resumed   = `thread.list has another "status":"idle"`
	attention = `thread.get {"id":"$thread"} has "status":"attention"`
	asks      = `thread.pending {"id":"$thread"} has "requestId"`
	// What the thread says to the two wakes of a request, each from its own capture: the items
	// of one that is played twice have the same ids.
	heardNo  = `thread.transcript {"id":"$thread"} has Order from Sun`
	heardYes = `thread.transcript {"id":"$thread"} has Invalid API key`
	asked    = `thread.transcript {"id":"$lead"} has asks you something`
	heard    = `thread.transcript {"id":"$ember"} has another "kind":"turn-end"`
	linked   = `thread.get {"id":"$thread"} has "linkedPullRequests":[{`
	ready    = `plugin.logs {"name":"$plugin"} has another ready: `
	running  = `plugin.get {"name":"$plugin"} has "state":"running"`
	fetching = `thread.get {"id":"$setup"} has "state":"running"`
	// noCards: none is shown. The closed ones are in an items of their own, so what follows the list
	// is part of it.
	noCards  = `notification.list {"closed":50} has "items":[],"unseen":`
	canceled = `thread.get {"id":"$setup"} has "phase":"cancelled"`
	// The daemon notes that a setup script has run only after its terminal says that it exited.
	setUp = `skill.installed has "setupScript":"install.sh"}`
)

func repo(name string) step {
	return func(t *testing.T, w *world) {
		t.Helper()
		w.ids[name] = w.Root + "/" + name
		w.Write(t, name+"/a.txt", "one\n", 0o600)
		w.Git(t, name, "init", "-q")
		w.Git(t, name, "add", ".")
		w.Git(t, name, "commit", "-qm", "one")
		w.Git(t, "", "init", "-q", "--bare", name+".git")
		w.Git(t, name, "remote", "add", "origin", "../"+name+".git")
		w.Git(t, name, "push", "-qu", "origin", "main")
	}
}

var threads = []Action{
	{Name: "project.add", Args: Args{"path": "$app"}, Makes: ids{"project": "id"}, Before: steps{repo("app")},
		Changes: "project.list"},
	{Name: "project.add", Args: Args{"path": "$lib"}, Makes: ids{"second": "id"}, Before: steps{repo("lib")},
		Changes: "project.list"},
	{Name: "workspace.new", Args: Args{"name": "Both", "projects": "$project,$second"}, Makes: ids{"workspace": "id"},
		Changes: "workspace.list"},
	{Name: "thread.new", Args: Args{"project": "$project", "prompt": "Hello", "name": "First"}, Before: steps{claude("text-table.jsonl", "text-table.jsonl", "interrupt-pending.jsonl", "ask.jsonl"), keeps},
		Makes: ids{"thread": "thread.id"}, Until: []string{finished, saved},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "thread.fork", Args: Args{"id": "$thread", "name": "Fork"}, Makes: ids{"fork": "id"}, Until: []string{resumed},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "thread.send", Args: Args{"id": "$thread", "text": "Once more"}, Until: []string{finished},
		Changes: "thread.get thread.list thread.transcript", Later: "thread.get thread.list thread.mcp thread.transcript"},
	{Name: "thread.send", Args: Args{"id": "$thread", "text": "Write"}, Until: []string{asks, attention},
		Changes: "thread.get thread.list thread.transcript", Later: "thread.get thread.list thread.mcp thread.pending thread.transcript"},
	{Name: "thread.interrupt", Args: Args{"id": "$thread"}, Until: []string{idle},
		Later: "thread.get thread.list thread.pending thread.transcript"},
	{Name: "thread.unread", Args: Args{"id": "$thread"},
		Changes: "thread.get thread.list"},
	{Name: "thread.send", Args: Args{"id": "$thread", "text": "Ask"}, Until: []string{asks, attention},
		Changes: "thread.get thread.list thread.transcript", Later: "thread.get thread.list thread.mcp thread.pending thread.transcript"},
	{Name: "thread.respond", Args: Args{"id": "$thread", "answer": "Red"}, Until: []string{finished},
		Changes: "thread.get thread.list thread.pending thread.transcript", Later: "thread.get thread.list thread.transcript"},
	{Name: "thread.rename", Args: Args{"id": "$thread", "name": "Second"},
		Changes: "thread.get thread.list"},
	{Name: "thread.label", Args: Args{"id": "$thread", "add": "red"},
		Changes: "thread.get thread.list"},
	{Name: "thread.pin", Args: Args{"id": "$thread", "pinned": true},
		Changes: "thread.get thread.list"},
	{Name: "thread.budget", Args: Args{"id": "$thread", "usd": 5},
		Changes: "thread.get thread.list"},
	{Name: "thread.set-model", Args: Args{"id": "$thread", "model": "claude-haiku-5-5[1m]"},
		Changes: "thread.get thread.list"},
	{Name: "thread.set-mode", Args: Args{"id": "$thread", "permission": "supervised"},
		Changes: "thread.get thread.list"},
	{Name: "thread.set-effort", Args: Args{"id": "$thread", "effort": "high"}, Until: []string{rethinks},
		Changes: "thread.get thread.list", Later: "thread.get thread.list thread.transcript"},
	{Name: "thread.report", Args: Args{"id": "$thread", "status": "progress", "summary": "Half"},
		Changes: "thread.get thread.list"},
	{Name: "thread.look", Args: Args{"id": "$thread", "title": "Look"},
		Changes: "notification.list"},
	{Name: "thread.subscribe", Args: Args{"id": "$thread", "at": "2099-01-01T00:00:00Z"}, Makes: ids{"subscription": "subscription.id"},
		Changes: "thread.subscriptions"},
	{Name: "thread.unsubscribe", Args: Args{"id": "$thread", "subscription": "$subscription"},
		Changes: "thread.subscriptions"},
	{Name: "thread.subscribe", Args: Args{"id": "$thread", "at": "2099-01-01T00:00:00Z"},
		Changes: "thread.subscriptions"},
	{Name: "thread.stop-waiting", Args: Args{"id": "$thread"},
		Changes: "thread.subscriptions"},
	{Name: "thread.snooze", Args: Args{"id": "$thread", "until": "2099-01-01T00:00:00Z"},
		Changes: "thread.get thread.list"},
	{Name: "thread.unsnooze", Args: Args{"id": "$thread"},
		Changes: "thread.get thread.list"},
	{Name: "thread.snooze.default", Args: Args{"id": "$thread"},
		Changes: "thread.get thread.list"},
	{Name: "thread.workspace", Args: Args{"id": "$thread", "workspace": "$workspace"},
		Changes: "thread.checkouts thread.get thread.list"},
	{Name: "thread.project.add", Args: Args{"id": "$thread", "project": "$second"}, Until: []string{regrouped},
		Changes: "thread.checkouts thread.get thread.list thread.transcript", Later: "thread.transcript"},
	{Name: "thread.run-in", Args: Args{"id": "$thread", "project": "$second"}, Until: []string{`thread.get {"id":"$thread"} has "worktreePath":"$lib"`},
		Changes: "thread.get thread.list", Later: "thread.checkouts thread.get thread.list"},
	{Name: "thread.project.remove", Args: Args{"id": "$thread", "project": "$project"}, Until: []string{regrouped},
		Changes: "thread.checkouts thread.get thread.list thread.transcript", Later: "thread.transcript"},
	{Name: "thread.mcp", Args: Args{"id": "$thread", "refresh": true},
		Changes: "thread.mcp"},
	{Name: "thread.compact", Args: Args{"id": "$thread"}, Until: []string{noCards},
		Changes: "thread.get thread.list thread.transcript", Later: "notification.list thread.get thread.list thread.mcp thread.transcript"},
	{Name: "thread.restart", Args: Args{"id": "$thread"}, Until: []string{restarted},
		Later: "thread.transcript"},
	{Name: "thread.reseed", Args: Args{"id": "$thread", "prefix": "Anew"}, Until: []string{`thread.get {"id":"$thread"} has "disconnectReason":"reseed"`},
		Changes: "thread.get thread.list", Later: "thread.get thread.list thread.transcript"},
	{Name: "thread.regenerate-name", Args: Args{"id": "$thread"},
		Changes: "thread.get thread.list"},
	{Name: "terminal.new", Args: Args{"cwd": "$app"}, Makes: ids{"terminal": "id"}, Until: []string{`terminal.text {"id":"$terminal"} has $`},
		Changes: "terminal.list"},
	{Name: "terminal.quick", Args: Args{"thread": "$thread", "open": true},
		Changes: "terminal.list"},
	{Name: "artifact.attach", Args: Args{"path": "$page", "thread": "$thread"}, Before: steps{folder("page", "page.html")}, Makes: ids{"artifact": "artifact.id"},
		Changes: "artifact.list thread.transcript"},
	{Name: "artifact.edit", Args: Args{"artifact": "$artifact", "title": "Usage"},
		Changes: "artifact.list"},
	{Name: "artifact.save", Args: Args{"artifact": "$artifact"},
		Changes: "artifact.list"},
	// A document saved twice, then back to the first version. Not the page, which is the one the
	// page that watches is.
	{Name: "artifact.edit", Args: Args{"artifact": "$notes", "version": 1}, Before: steps{
		file("notes.md", "One"), folder("notesfile", "notes.md"),
		with("artifact.attach", Args{"path": "$notesfile", "thread": "$thread"}, ids{"notes": "artifact.id"}),
		with("artifact.save", Args{"artifact": "$notes"}, nil), file("notes.md", "Two"), with("artifact.save", Args{"artifact": "$notes"}, nil),
	},
		Changes: "artifact.list"},
	{Name: "thread.artifact.link", Args: Args{"artifact": "$artifact", "thread": "$thread", "linked": false},
		Changes: "artifact.list"},
	{Name: "thread.artifact.link", Args: Args{"artifact": "$artifact", "thread": "$thread"},
		Changes: "artifact.list"},
	{Name: "page.open", Args: Args{"path": "$opened", "thread": "$thread"}, Before: steps{file("opened.html", "A page"), folder("opened", "opened.html")},
		Changes: "artifact.list"},
	{Name: "page.export", Args: Args{"path": "$opened", "to": "$file"}, Before: steps{folder("file", "exported.html")},
		Changes: "file.stat"},
	{Name: "view.visual", Args: Args{"html": "<b>hi</b>", "thread": "$thread"},
		Changes: "thread.transcript"},
	{Name: "file.export", Args: Args{"path": "out.csv", "text": "a", "thread": "$thread"}, Before: steps{folder("file", "lib/out.csv")},
		Changes: "file.stat thread.checkouts"},
	{Name: "tab.rename", Args: Args{"tab": "$tab", "name": "Third"}, Before: steps{with("thread.open", Args{"id": "$thread"}, nil), with("layout.get", Args{"thread": "$thread"}, ids{"tab": "spaces.root.children.tabs.id"})},
		Changes: "thread.get thread.list"},
	{Name: "tab.rename", Args: Args{"tab": "$tab", "auto": true},
		Changes: "thread.get thread.list"},
	{Name: "thread.archive", Args: Args{"id": "$thread"},
		Changes: "terminal.list thread.get thread.list"},
	{Name: "thread.archive", Args: Args{"id": "$thread", "archived": false},
		Changes: "thread.get thread.list"},
	{Name: "thread.new", Args: Args{"no-project": true, "prompt": "Hello", "name": "Loose"}, Before: steps{claude("text-table.jsonl")}, Makes: ids{"thread": "thread.id"}, Until: []string{finished},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "thread.move", Args: Args{"id": "$thread", "to": "$project"},
		Changes: "thread.checkouts thread.get thread.list thread.transcript"},
	{Name: "space.remove", Args: Args{"space": "$space", "archive": true}, Before: steps{with("space.new", Args{"name": "Work"}, ids{"space": "spaceId"}), with("thread.space.move", Args{"id": "$thread", "space": "$space"}, nil)},
		Changes: "thread.get thread.list"},
	{Name: "thread.new-like", Args: Args{"id": "$thread"}, Makes: ids{"like": "id"}, Until: []string{resumed},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "thread.remove", Args: Args{"id": "$thread"},
		Changes: "plugin.menu thread.agents thread.checkouts thread.commands thread.get thread.mcp thread.pending thread.removed thread.subscriptions thread.transcript thread.usage"},
	// A thread that works on, with a child.
	{Name: "thread.new", Args: Args{"project": "$project", "prompt": "Hello", "name": "Lead"}, Before: steps{claude("interrupt-pending.jsonl")}, Makes: ids{"thread": "thread.id", "lead": "thread.id"}, Until: []string{asks, attention},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "thread.mcp-reconnect", Args: Args{"id": "$thread", "server": "broken"},
		Changes: "thread.mcp"},
	{Name: "thread.send", Args: Args{"id": "$thread", "text": "Wait"}, Makes: ids{"message": "item.id"},
		Changes: "thread.transcript"},
	{Name: "thread.message.cancel", Args: Args{"id": "$thread", "message": "$message"},
		Changes: "thread.transcript"},
	{Name: "thread.new", Args: Args{"project": "$project", "prompt": "Hello", "name": "Worker", "created-by": "$lead"}, Before: steps{claude("ask.jsonl")}, Makes: ids{"thread": "thread.id"}, Until: []string{asks, attention},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "thread.pass-up", As: "$lead", Args: Args{"id": "$thread"},
		Changes: "thread.pending thread.transcript"},
	// It opens what another thread made, and links it.
	{Name: "artifact.open", As: "$lead", Args: Args{"artifact": "$artifact"},
		Changes: "artifact.list"},
	{Name: "view.open.file", As: "$lead", Args: Args{"path": "$opened"},
		Changes: "artifact.list"},
	{Name: "artifact.open", As: "$lead", Args: Args{"artifact": "$notes", "version": 2},
		Changes: "artifact.list"},
	{Name: "artifact.delete", Args: Args{"artifact": "$notes"},
		Changes: "artifact.list"},
	{Name: "thread.respond", Args: Args{"id": "$thread", "answer": "Red"}, Until: []string{finished},
		Changes: "thread.get thread.list thread.pending thread.transcript", Later: "thread.get thread.list thread.transcript"},
	// The lead gets the question with its other wakes, once it can take one.
	{Name: "thread.ask", Args: Args{"id": "$thread", "question": "Which?", "assuming": "Red"}, Until: []string{asked},
		Later: "thread.transcript"},
	{Name: "thread.send", Args: Args{"id": "$lead", "text": "Wait more"}, Makes: ids{"message": "item.id"}, Before: steps{func(_ *testing.T, w *world) { w.ids["thread"] = w.ids["lead"] }},
		Changes: "thread.transcript"},
	{Name: "thread.restart", Args: Args{"id": "$thread"}, Before: steps{claude("text-table.jsonl")}, Until: []string{restarted},
		Later: "thread.get thread.list thread.pending thread.transcript"},
	{Name: "thread.message.resend", Args: Args{"id": "$thread", "message": "$message"}, Until: []string{finished},
		Changes: "thread.get thread.list thread.transcript", Later: "thread.get thread.list thread.mcp thread.transcript"},
	// A setup whose fetch waits for a remote that says nothing.
	{Name: "thread.new", User: true, Args: Args{"project": "$second", "prompt": "Hello", "name": "Slow", "new-worktree": true, "background-setup": true}, Before: steps{git("lib", "config", "remote.origin.uploadpack", "cat -")},
		Makes: ids{"setup": "thread.id"}, Until: []string{fetching},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "thread.setup.cancel", Args: Args{"id": "$setup"}, Until: []string{canceled},
		Changes: "thread.get thread.list thread.transcript"},
	{Name: "thread.setup.retry", Args: Args{"id": "$setup"}, Until: []string{fetching},
		Changes: "thread.get thread.list thread.transcript", Later: "thread.get thread.list"},
	{Name: "thread.setup.cancel", Args: Args{"id": "$setup"}, Until: []string{canceled},
		Changes: "thread.get thread.list thread.transcript"},
	{Name: "thread.setup.discard", Args: Args{"id": "$setup"},
		Changes: "thread.checkouts thread.get thread.list thread.pending thread.subscriptions thread.transcript thread.usage"},
	// A thread's command that waits for the user: denied, and allowed.
	{Name: "thread.new", Args: Args{"project": "$project", "prompt": "Hello", "name": "Asker"}, Before: steps{claude("image.jsonl", "text-table.jsonl", "api-error.jsonl")}, Makes: ids{"thread": "thread.id"}, Until: []string{finished},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "terminal.new", As: "$thread", Asks: true, Args: Args{"run": "echo made", "reason": "to try"}, Makes: ids{"request": "requestId"},
		Changes: "request.list thread.get thread.list thread.pending thread.transcript"},
	{Name: "request.answer", User: true, Args: Args{"id": "$request", "decision": "deny", "message": "not now"}, Until: []string{heardNo, finished},
		Changes: "request.list thread.get thread.list thread.pending thread.transcript", Later: "thread.get thread.list thread.mcp thread.transcript"},
	{Name: "terminal.new", As: "$thread", Asks: true, Args: Args{"run": "echo made", "reason": "to try"}, Makes: ids{"request": "requestId"},
		Changes: "request.list thread.get thread.list thread.pending thread.transcript"},
	{Name: "request.answer", User: true, Args: Args{"id": "$request", "decision": "allow"}, Until: []string{heardYes, attention},
		Changes: "request.list thread.get thread.list thread.pending thread.transcript", Later: "request.list terminal.list thread.get thread.list thread.transcript"},
}

var projects = []Action{
	{Name: "project.add", Args: Args{"path": "$app"}, Makes: ids{"project": "id"}, Before: steps{repo("app"), folder("worktree", "app")},
		Changes: "project.list"},
	{Name: "project.rename", Args: Args{"project": "$project", "name": "App"},
		Changes: "project.get project.list"},
	{Name: "project.files.include", User: true, Args: Args{"project": "$project", "patterns": ".env"},
		Changes: "project.get project.list"},
	{Name: "project.refresh", Args: Args{"project": "$project"}, Meanwhile: steps{git("app", "branch", "by-hand")},
		Changes: "git.changes git.refs"},
	{Name: "project.worktree.new", Args: Args{"project": "$project", "branch": "side"}, Makes: ids{"side": "path"},
		Changes: "git.changes git.refs git.worktrees"},
	{Name: "project.worktree.remove", Args: Args{"project": "$project", "path": "$side", "delete-branch": true, "force": true},
		Changes: "git.changes git.refs git.worktrees"},
	{Name: "project.branch.delete", Args: Args{"project": "$project", "branch": "by-hand", "force": true},
		Changes: "git.changes git.refs"},
	{Name: "project.worktree.new", Args: Args{"project": "$project", "branch": "side"}, Makes: ids{"side": "path"},
		Changes: "git.changes git.refs git.worktrees"},
	{Name: "project.worktree.cleanup", Args: Args{"project": "$project", "path": "$side"}, Before: steps{
		commitIn("side", "side"), func(t *testing.T, w *world) {
			t.Helper()
			w.Git(t, "app", "merge", "-q", "side")
			w.Git(t, "app", "push", "-q")
		}, look,
	},
		Changes: "git.changes git.operations git.worktrees"},
	{Name: "git.fetch", Args: Args{"worktree": "$worktree"}, Before: steps{
		git("", "clone", "-q", "app.git", "other"), file("other/b.txt", "two\n"), git("other", "add", "."), git("other", "commit", "-qm", "two"), git("other", "push", "-q"),
	}, Makes: ids{"operation": "id"},
		Changes: "git.changes git.operations git.refs git.worktree git.worktrees"},
	{Name: "git.pull", Args: Args{"worktree": "$worktree"},
		Changes: "git.changes git.operations git.refs git.worktree git.worktrees"},
	{Name: "git.push", Args: Args{"worktree": "$worktree"}, Before: steps{git("app", "commit", "-q", "--allow-empty", "-m", "three"), look},
		Changes: "git.changes git.operations git.refs git.worktree git.worktrees"},
	{Name: "action.add", User: true, Args: Args{"project": "$project", "name": "Say", "command": "echo hello"}, Makes: ids{"action": "id"},
		Changes: "action.last action.list"},
	{Name: "action.edit", User: true, Args: Args{"project": "$project", "action": "$action", "command": "echo hello again"},
		Changes: "action.get action.last action.list"},
	{Name: "action.run", Args: Args{"action": "$action", "background": true, "wait": true, "here": "$app"}, Makes: ids{"run": "id"},
		Changes: "action.get action.last action.list action.runs"},
	{Name: "action.edit", User: true, Args: Args{"project": "$project", "action": "$action", "command": "sleep 600"},
		Changes: "action.get action.last action.list"},
	{Name: "action.run", Args: Args{"action": "$action", "background": true, "here": "$app"}, Makes: ids{"run": "id"},
		Changes: "action.get action.last action.list action.runs"},
	{Name: "action.stop", Args: Args{"run": "$run"}, Until: []string{`action.run.get {"id":"$run"} has "endedAt"`},
		Later: "action.run.get action.runs"},
	{Name: "action.remove", User: true, Args: Args{"project": "$project", "action": "$action"},
		Changes: "action.get action.last action.list"},
	{Name: "project.create", Args: Args{"name": "fresh"}, Makes: ids{"fresh": "id"},
		Changes: "project.list"},
	{Name: "project.delete", User: true, Args: Args{"project": "$fresh"},
		Changes: "project.list"},
	{Name: "project.add", Args: Args{"path": "$plain"}, Makes: ids{"plain": "id"}, Before: steps{file("plain/a.txt", ""), folder("plain", "plain")},
		Changes: "project.list"},
	{Name: "project.git.init", Args: Args{"project": "$plain"},
		Changes: "project.list"},
	{Name: "workspace.new", Args: Args{"name": "Both", "projects": "$project", "root": "$many"}, Makes: ids{"workspace": "id"}, Before: steps{folder("many", "many"), file("many/x/a.txt", ""), folder("empty", "empty"), file("empty/a.txt", "")},
		Changes: "workspace.list"},
	{Name: "workspace.rename", Args: Args{"name": "All", "workspace": "$workspace"},
		Changes: "workspace.get workspace.list"},
	{Name: "workspace.add-project", Args: Args{"project": "$plain", "workspace": "$workspace"},
		Changes: "workspace.get workspace.list"},
	{Name: "workspace.set-primary", Args: Args{"primary": "$plain", "workspace": "$workspace"},
		Changes: "workspace.get workspace.list"},
	{Name: "workspace.set-root", Args: Args{"root": "$empty", "workspace": "$workspace"},
		Changes: "workspace.get workspace.list"},
	{Name: "workspace.remove-project", Args: Args{"project": "$plain", "workspace": "$workspace"},
		Changes: "workspace.get workspace.list"},
	{Name: "workspace.remove", Args: Args{"workspace": "$workspace"},
		Changes: "workspace.get workspace.list"},
	{Name: "project.add-workspace", Args: Args{"folder": "$many"}, Before: steps{git("many/x", "init", "-q"), git("many/x", "commit", "-q", "--allow-empty", "-m", "one")},
		Changes: "project.list workspace.list"},
	{Name: "project.github.publish", Args: Args{"project": "$plain", "owner": "o", "name": "plain", "visibility": "private"},
		Changes: "project.list"},
	{Name: "project.clone", Args: Args{"repo": "o/app"},
		Changes: "project.list"},
	{Name: "project.unregister", Args: Args{"project": "$project"},
		Changes: "action.last action.list action.run.get action.run.output action.runs git.changes git.operations git.refs git.worktree git.worktrees project.get project.list"},
}

// market is a marketplace of skills that Claude Code has.
func market(t *testing.T, w *world) {
	t.Helper()
	w.ids["market"] = marketplacetest.Checkout(w.t)
	w.Write(t, "fake/marketplaces.json", `[{"name":"tools","source":"github","repo":"o/tools","installLocation":"`+w.ids["market"]+`"}]`, 0o600)
}

// skillCommit changes a skill in the marketplace, on that day of June.
func skillCommit(name string, day int) step {
	return func(t *testing.T, w *world) {
		t.Helper()
		marketplacetest.Commit(t, w.ids["market"], time.Date(2026, time.June, day, 0, 0, 0, 0, time.UTC),
			map[string]string{"community/skills/" + name + "/SKILL.md": "---\nname: " + name + "\n---\nv2\n"})
	}
}

// receipt names the result of the task that is done, as a review of it does.
func receipt(t *testing.T, w *world) {
	t.Helper()
	read := w.command(t, true, "data.read", map[string]any{"resource": "ember.task.get", "args": w.filled(t, `{"id":"$task"}`)})
	done, err := time.Parse(time.RFC3339Nano, at(t, read, "updatedAt"))
	if err != nil {
		t.Fatal(err)
	}
	w.ids["receipt"] = w.ids["task"] + "@" + strconv.FormatInt(done.UnixMilli(), 10)
}

// agentSearch starts an agent search and leaves it running, which search.agent waits for.
func agentSearch(t *testing.T, w *world) {
	t.Helper()
	if err := os.Remove(filepath.Join(w.Claude, "token-search")); err != nil && !errors.Is(err, fs.ErrNotExist) {
		t.Fatal(err) // of the search before it
	}
	res, err := w.Search.StartAgent(t.Context(), connect.NewRequest(&v1.StartAgentSearchRequest{Question: "Which?"}))
	if err != nil {
		t.Fatal(err)
	}
	w.ids["search"] = res.Msg.Entry.Id
}

const myTheme = `{"id":"mine","name":"Mine","scheme":"dark","base":{"canvas":"#04070c","surface":"#0d1117","text":"#e6edf3","accent":"#4493f8",
	"success":"#56d364","warning":"#e3b341","error":"#ffa198","info":"#79c0ff","highlight":"#d2a8ff","terminal":{"foreground":"#e6edf3",
	"cursor":"#2f81f7","cursorText":"#6fc1ff","selection":"#e6edf3","ansi":["#484f58","#ff7b72","#3fb950","#d29922","#58a6ff","#bc8cff",
	"#39c5cf","#b1bac4","#6e7681","#ffa198","#56d364","#e3b341","#79c0ff","#d2a8ff","#56d4dd","#ffffff"]}}}`

var app = []Action{
	{Name: "memory.add", Args: Args{"text": "Likes tables"}, Makes: ids{"memory": "entry.id"},
		Changes: "memory.get"},
	{Name: "memory.remove", Args: Args{"id": "$memory"},
		Changes: "memory.get"},
	{Name: "memory.add", Args: Args{"text": "Likes lists"},
		Changes: "memory.get"},
	{Name: "memory.clear", User: true,
		Changes: "memory.get"},
	{Name: "settings.set", User: true, Args: Args{"key": "threads.default_effort", "value": "high"},
		Changes: "settings.file settings.get"},
	{Name: "settings.reset", User: true, Args: Args{"key": "threads.default_effort"},
		Changes: "settings.file settings.get"},
	{Name: "notification.post", Args: Args{"title": "Hello", "key": "hello"}, Makes: ids{"notification": "notification.id"},
		Changes: "notification.list"},
	{Name: "notification.seen", Args: Args{"id": "$notification"},
		Changes: "notification.get notification.list"},
	{Name: "notification.snooze", Args: Args{"id": "$notification", "until": "2099-01-01T00:00:00Z"},
		Changes: "notification.get notification.list"},
	{Name: "notification.withdraw", Args: Args{"key": "hello"},
		Changes: "notification.get notification.list"},
	{Name: "notification.post", Args: Args{"title": "Hello again", "key": "again"}, Makes: ids{"notification": "notification.id"},
		Changes: "notification.list"},
	{Name: "notification.dismiss", Args: Args{"id": "$notification"},
		Changes: "notification.get notification.list"},
	{Name: "notification.post", Args: Args{"title": "Hello once more", "key": "more"},
		Changes: "notification.list"},
	{Name: "notification.clear",
		Changes: "notification.list"},
	{Name: "theme.duplicate", Args: Args{"theme": "dracula"}, Makes: ids{"theme": "theme.id"},
		Changes: "settings.schema theme.list"},
	{Name: "theme.set-dark", Args: Args{"theme": "$theme"},
		Changes: "settings.file settings.get theme.get theme.list"},
	{Name: "theme.set-light", Args: Args{"theme": "solarized-light"},
		Changes: "settings.file settings.get theme.list"},
	{Name: "theme.set-scheme", Args: Args{"scheme": "dark"},
		Changes: "settings.file settings.get theme.list"},
	{Name: "theme.reset", Args: Args{"slot": "dark"},
		Changes: "settings.file settings.get theme.get theme.list"},
	{Name: "theme.delete", Args: Args{"theme": "$theme"},
		Changes: "settings.schema theme.check theme.get theme.list"},
	{Name: "search.find", User: true, Args: Args{"query": "table", "hits": 3}, Makes: ids{"search": "id"},
		Changes: "search.recent"},
	{Name: "search.forget", Args: Args{"id": "$search"},
		Changes: "search.get search.recent"},
	{Name: "search.find", User: true, Args: Args{"query": "table", "hits": 3},
		Changes: "search.recent"},
	{Name: "search.clear",
		Changes: "search.recent"},
	{Name: "theme.save", Args: Args{"file": "$mine"}, Before: steps{file("mine.json", myTheme), folder("mine", "mine.json")}, Makes: ids{"theme": "theme.id", "version": "contrast.version"},
		Changes: "settings.schema theme.list"},
	{Name: "theme.save", Args: Args{"file": "$mine"}, Before: steps{file("mine.json", strings.ReplaceAll(myTheme, "#04070c", "#000000"))},
		Changes: "theme.check theme.get theme.list"},
	{Name: "theme.restore", Args: Args{"theme": "$theme", "version": "$version"},
		Changes: "theme.check theme.get theme.list"},
	{Name: "terminal.new-free", User: true, Args: Args{"argv": "cat"}, Makes: ids{"terminal": "id"},
		Changes: "terminal.list"},
	{Name: "terminal.kill", Args: Args{"id": "$terminal"}, Until: []string{`terminal.get {"id":"$terminal"} has not-found`},
		Later: "terminal.get terminal.list terminal.text"},
	{Name: "terminal.new-free", User: true, Args: Args{"argv": "cat"}, Makes: ids{"terminal": "id"},
		Changes: "terminal.list"},
	{Name: "terminal.close", Args: Args{"id": "$terminal"},
		Changes: "terminal.get terminal.list terminal.text"},
	{Name: "terminal.new-free", User: true, Args: Args{"argv": "cat"}, Makes: ids{"terminal": "id"},
		Changes: "terminal.list"},
	{Name: "terminal.reset", Args: Args{"id": "$terminal"},
		Changes: "terminal.get terminal.list terminal.text"},
	{Name: "terminal.new-free", Makes: ids{"terminal": "id"}, Until: []string{`terminal.text {"id":"$terminal"} has $`},
		Changes: "terminal.list"},
	{Name: "terminal.rerun", User: true, Args: Args{"id": "$terminal", "command": "echo 'a''b'"}, Until: []string{`terminal.text {"id":"$terminal"} has ab`},
		Later: "terminal.text"},
	{Name: "plugin.copy", User: true, Args: Args{"name": "file-viewer", "as": "mine"}, Makes: ids{"plugin": "name", "plug": "devPath"},
		Changes: "plugin.installs plugin.list"},
	{Name: "plugin.enable", User: true, Args: Args{"name": "$plugin"}, Until: []string{ready, running},
		Changes: "daemon.capabilities plugin.get plugin.list plugin.logs settings.file settings.get settings.schema", Later: "plugin.get plugin.list plugin.logs"},
	{Name: "plugin.restart", Args: Args{"name": "$plugin"}, Until: []string{ready, running},
		Changes: "plugin.get plugin.list plugin.logs", Later: "plugin.get plugin.list plugin.logs"},
	{Name: "plugin.disable", Args: Args{"name": "$plugin"},
		Changes: "daemon.capabilities plugin.get plugin.list plugin.logs settings.file settings.get settings.schema"},
	{Name: "plugin.reload", Meanwhile: steps{file(".code-foundry/plugins/by-hand/plugin.json", `{"name":"by-hand","version":"0.1.0"}`)},
		Changes: "plugin.list"},
	{Name: "plugin.uninstall", Args: Args{"name": "$plugin"},
		Changes: "plugin.get plugin.list plugin.logs"},
	{Name: "plugin.dev", User: true, Args: Args{"path": "$plug"}, Until: []string{ready, running},
		Changes: "daemon.capabilities plugin.get plugin.list plugin.logs settings.file settings.get settings.schema", Later: "plugin.get plugin.list plugin.logs"},
	{Name: "plugin.skills.disable", Args: Args{"name": "$plugin", "skill": "taught"}, Before: steps{
		file("taught/plugin.json", `{"name":"taught","version":"0.1.0","protocol":2,"skills":"skills","surfaces":[{"id":"main","title":"Taught","entry":"ui/index.html","scope":"global"}]}`),
		file("taught/ui/index.html", "<!doctype html><title>Taught</title>"),
		file("taught/skills/taught/SKILL.md", "---\ndescription: Use it to test plugin skills.\n---\nSay hello."),
		folder("taught", "taught"), with("plugin.dev", Args{"path": "$taught"}, ids{"plugin": "plugin.name"}),
	},
		Changes: "plugin.get plugin.list plugin.logs"},
	{Name: "plugin.skills.enable", Args: Args{"name": "$plugin", "skill": "taught"},
		Changes: "plugin.get plugin.list plugin.logs"},
	{Name: "skill.search", Args: Args{"refresh": true}, Before: steps{market},
		Changes: "skill.registries skill.search"},
	{Name: "skill.refresh", Meanwhile: steps{skillCommit("another", 1)},
		Changes: "skill.registries"},
	{Name: "skill.install", Args: Args{"name": "haiku-writer"},
		Changes: "skill.installed skill.registries skill.search"},
	{Name: "skill.disable", Args: Args{"name": "haiku-writer"},
		Changes: "skill.installed skill.registries skill.search"},
	{Name: "skill.enable", Args: Args{"name": "haiku-writer"},
		Changes: "skill.installed skill.registries skill.search"},
	{Name: "skill.update", Args: Args{"name": "haiku-writer"}, Before: steps{skillCommit("haiku-writer", 2), with("skill.refresh", nil, nil)},
		Changes: "skill.installed skill.registries skill.search"},
	{Name: "project.add", Args: Args{"path": "$app"}, Makes: ids{"project": "id"}, Before: steps{repo("app")},
		Changes: "project.list"},
	{Name: "skill.install", Args: Args{"name": "pr-review"},
		Changes: "skill.installed skill.registries"},
	{Name: "skill.setup", User: true, Args: Args{"name": "pr-review"}, Before: steps{func(_ *testing.T, w *world) { w.Active = w.ids["app"] }},
		Makes: ids{"terminal": "id"}, Until: []string{`terminal.get {"id":"$terminal"} has "state":"exited"`, setUp},
		Changes: "terminal.list", Later: "skill.installed skill.registries terminal.list"},
	{Name: "terminal.remove", Args: Args{"id": "$terminal"},
		Changes: "terminal.get terminal.list terminal.text"},
	{Name: "skill.uninstall", Args: Args{"name": "haiku-writer"},
		Changes: "skill.installed skill.registries skill.search"},
	{Name: "skill.remove", Args: Args{"name": "mine"}, Before: steps{file(".claude/skills/mine/SKILL.md", "---\nname: mine\ndescription: Mine\n---\nDo.")},
		Changes: "skill.registries"},
	{Name: "search.agent", Args: Args{"question": "Which table?"}, Before: steps{claude("text-table.jsonl"), keeps}, Makes: ids{"search": "id"},
		Changes: "search.recent"},
	{Name: "search.seen", User: true, Args: Args{"id": "$search"},
		Changes: "search.get search.recent"},
	{Name: "search.promote", Args: Args{"id": "$search"}, Until: []string{`thread.list has "statusReason":"finished"`},
		Changes: "search.get search.recent thread.list", Later: "thread.list"},
	{Name: "theme.ask", Args: Args{"description": "Warm"}, Makes: ids{"thread": "id"}, Until: []string{finished},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "search.report", As: "search", Args: Args{"search": "$search", "thread": "$thread", "item": "#2", "quote": "Order from Sun", "why": "It has one"}, Before: steps{claude(), agentSearch},
		Changes: "search.get search.recent"},
	{Name: "search.open-hit", User: true, Args: Args{"id": "$search", "hit": 1},
		Changes: "search.get search.recent"},
	{Name: "search.stop", Args: Args{"id": "$search"},
		Changes: "search.get search.recent"},
	{Name: "search.forget", Args: Args{"id": "$search"},
		Changes: "search.get search.recent"},
}

var emberStory = []Action{
	{Name: "project.add", Args: Args{"path": "$app"}, Makes: ids{"project": "id"}, Before: steps{repo("app")},
		Changes: "project.list"},
	{Name: "ember.enable", User: true, Before: steps{claude("text-table.jsonl", "text-table.jsonl", "image.jsonl")},
		Changes: "ember.status settings.file settings.get"},
	{Name: "thread.send", User: true, Args: Args{"id": "$thread", "text": "Remind me of tables"}, Before: steps{read("thread", "ember.status", "threadId")}, Until: []string{finished},
		Changes: "ember.request.messages thread.get thread.transcript", Later: "ember.status thread.get thread.mcp thread.transcript"},
	{Name: "ember.request.add", User: true, Args: Args{"id": "$item", "title": "Tables"}, Before: steps{read("item", "ember.request.messages", "items.itemId")}, Makes: ids{"request": "id"},
		Changes: "ember.request.list ember.request.messages"},
	{Name: "ember.task.add", User: true, Args: Args{"title": "Try", "request": "$request"}, Makes: ids{"task": "id"},
		Changes: "ember.board ember.request.list ember.status"},
	{Name: "ember.task.update", User: true, Args: Args{"id": "$task", "detail": "Again"},
		Changes: "ember.board ember.request.list ember.task.get"},
	{Name: "thread.send", User: true, Args: Args{"id": "$thread", "text": "Go on"}, Until: []string{finished},
		Changes: "ember.request.messages thread.get thread.transcript", Later: "thread.get thread.mcp thread.transcript"},
	{Name: "ember.request.link", User: true, Args: Args{"id": "$request", "item": "$item", "decision": true}, Before: steps{read("item", "ember.request.messages", "items.itemId")},
		Changes: "ember.request.list ember.request.messages"},
	{Name: "ember.task.done", User: true, Args: Args{"id": "$task", "outcome": "Done"},
		Changes: "ember.board ember.request.list ember.status ember.task.get ember.task.versions"},
	{Name: "ember.task.add", User: true, Args: Args{"title": "Another"}, Makes: ids{"task": "id"},
		Changes: "ember.board ember.status"},
	{Name: "ember.task.cancel", User: true, Args: Args{"id": "$task"},
		Changes: "ember.board ember.status ember.task.get"},
	// Ember is told of it a second after the task's thread ends, and has a turn of its own then.
	{Name: "ember.task.start", User: true, Args: Args{"title": "Work", "project": "$project", "prompt": "Hello", "new-worktree": false}, Before: steps{read("ember", "ember.status", "threadId")},
		Makes: ids{"task": "task.id", "thread": "threadId"}, Until: []string{finished, heard},
		Changes: "ember.board ember.status thread.get thread.list thread.subscriptions", Later: "ember.board ember.status thread.list thread.transcript"},
	{Name: "ember.task.done", User: true, Args: Args{"id": "$task", "outcome": "Done"},
		Changes: "ember.board ember.status ember.task.get ember.task.versions"},
	{Name: "ember.task.revise", User: true, Args: Args{"receipt": "$receipt"}, Before: steps{receipt},
		Changes: "ember.board ember.status ember.task.get"},
	{Name: "ember.followup.propose", User: true, Args: Args{"item": "$item", "changes": `[{"action":"create","requestId":"$request","title":"Look","instruction":"Look again","at":"2099-01-01T00:00:00Z"}]`}, Makes: ids{"proposal": "id"},
		Changes: "ember.followup.list"},
	{Name: "ember.followup.decide", User: true, Args: Args{"id": "$proposal", "approve": true},
		Changes: "ember.followup.list"},
	{Name: "ember.followup.act", User: true, Args: Args{"id": "$followup", "revision": 1, "action": "cancel"}, Before: steps{read("followup", "ember.followup.list", "followUps.id")},
		Changes: "ember.followup.list"},
	{Name: "ember.memory.add", User: true, Args: Args{"text": "Likes tables", "kind": "working"}, Makes: ids{"fact": "id"},
		Changes: "ember.memory.list"},
	{Name: "ember.memory.edit", User: true, Args: Args{"id": "$fact", "text": "Likes lists", "kind": "working"},
		Changes: "ember.memory.list"},
	{Name: "ember.memory.forget", User: true, Args: Args{"id": "$fact"},
		Changes: "ember.memory.list"},
	{Name: "ember.remember", User: true, Args: Args{"fact": "Likes lists"},
		Changes: "ember.memory.list"},
	{Name: "ember.reseed", User: true,
		Changes: "ember.status"},
	{Name: "ember.reset.apply", User: true, Args: Args{"token": "$token", "confirmation": "RESET"}, Before: steps{with("ember.reset.prepare", nil, ids{"token": "token"})},
		Changes: "ember.archive.list ember.board ember.followup.list ember.memory.list ember.request.list ember.request.messages ember.status ember.task.get ember.task.versions thread.transcript"},
	{Name: "ember.disable", User: true,
		Changes: "ember.status settings.file settings.get"},
}

// web is a project whose repository is o/web on GitHub, which is a local one for git
// (standInRemote).
func web(t *testing.T, w *world) {
	t.Helper()
	repo("web")(t, w)
	w.Git(t, "web", "push", "-q", "origin", "main:feature", "main:theirs")
	w.Git(t, "web", "remote", "set-url", "origin", "https://github.com/o/web.git")
	w.Git(t, "web", "config", "remote.origin.vcs", "standin")
}

// pr has the pull request in view, and its branch.
func pr(number, branch string) step {
	return func(_ *testing.T, w *world) { w.ids["pr"], w.ids["branch"] = number, branch }
}

const head1 = "0000000000000000000000000000000000000001"

// PullRequests are the actions on GitHub. Who runs them has a GitHub with o/web: #1 of the
// user's, with two tasks and its branch feature, #2 of somebody's who asks them for a review.
var PullRequests = []Action{
	// The page's read of the branch has it polled soon, project or not: it shows #1 before.
	{Name: "project.add", Args: Args{"path": "$web"}, Makes: ids{"project": "id"}, Before: steps{web, folder("worktree", "web"), pr("1", "feature"), wait(`pr.branch {"repo":"o/web","branch":"$branch"} has "number":1`)},
		Until:   []string{`repo.activity {"repo":"o/web"} has "month"`},
		Changes: "pr.dashboard project.list repo.activity", Later: "pr.dashboard repo.activity"},
	{Name: "pr.refresh", Args: Args{"repo": "o/web", "number": 1}, Meanwhile: steps{file("fake/commented", "")},
		Changes: "pr.branch pr.dashboard pr.detail pr.get"},
	{Name: "pr.comment", Args: Args{"repo": "o/web", "number": 1, "body": "Hello"},
		Changes: "pr.branch pr.dashboard pr.detail pr.get"},
	{Name: "pr.checkbox", Args: Args{"repo": "o/web", "number": 1, "index": 1, "text": "Two", "checked": true},
		Changes: "pr.branch pr.dashboard pr.detail pr.get"},
	{Name: "pr.review.request", Args: Args{"repo": "o/web", "number": 1, "login": "kim"},
		Changes: "pr.branch pr.dashboard pr.detail pr.get pr.reviewers"},
	{Name: "pr.review.request", Args: Args{"repo": "o/web", "number": 1, "login": "kim", "requested": false},
		Changes: "pr.branch pr.dashboard pr.detail pr.get pr.reviewers"},
	{Name: "pr.draft", Args: Args{"repo": "o/web", "number": 1},
		Changes: "pr.branch pr.dashboard pr.detail pr.get"},
	{Name: "pr.ready", Args: Args{"repo": "o/web", "number": 1},
		Changes: "pr.branch pr.dashboard pr.detail pr.get"},
	{Name: "pr.auto-merge", Args: Args{"repo": "o/web", "number": 1, "method": "merge", "headSha": head1},
		Changes: "pr.branch pr.dashboard pr.detail pr.get"},
	{Name: "pr.auto-merge", Args: Args{"repo": "o/web", "number": 1, "on": false},
		Changes: "pr.branch pr.dashboard pr.detail pr.get"},
	{Name: "pr.close", Args: Args{"repo": "o/web", "number": 1},
		Changes: "pr.branch pr.dashboard pr.detail pr.get"},
	{Name: "pr.reopen", Args: Args{"repo": "o/web", "number": 1},
		Changes: "pr.branch pr.dashboard pr.detail pr.get"},
	{Name: "pr.merge", Args: Args{"repo": "o/web", "number": 1, "method": "merge", "headSha": head1, "deleteBranch": true},
		Changes: "pr.branch pr.dashboard pr.detail pr.get repo.activity"},
	{Name: "pr.revert", Args: Args{"repo": "o/web", "number": 1},
		Changes: "pr.dashboard"},
	{Name: "notification.act", Args: Args{"id": "$notification", "action": 2}, Before: steps{claude("text-table.jsonl"), read("notification", "notification.list", "items.id")}, Makes: ids{"thread": "contents.threadId"}, Until: []string{finished, noCards},
		Changes: "git.changes git.operations git.refs git.worktrees notification.get notification.list thread.list", Later: "notification.get notification.list thread.list"},
	{Name: "pr.review", Args: Args{"repo": "o/web", "number": 2, "verdict": "approve", "headSha": "0000000000000000000000000000000000000002"}, Before: steps{pr("2", "theirs")},
		Changes: "pr.dashboard pr.detail pr.get pr.reviewers"},
	{Name: "pr.create", Args: Args{"worktree": "$worktree", "title": "Side"}, Before: steps{git("web", "switch", "-qc", "side"), git("web", "commit", "-q", "--allow-empty", "-m", "side"), look, pr("2", "side")},
		Changes: "git.changes git.operations git.refs git.worktree git.worktrees pr.branch pr.dashboard"},
	{Name: "thread.new", Args: Args{"project": "$project", "prompt": "Hello", "name": "Reviews"}, Before: steps{claude("text-table.jsonl", "text-table.jsonl")}, Makes: ids{"thread": "thread.id"}, Until: []string{finished, linked},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "thread.pr.link", Args: Args{"id": "$thread", "pr": "o/web#2"},
		Changes: "thread.get thread.list"},
	{Name: "pr.task", Args: Args{"repo": "o/web", "number": 2, "kind": "review", "thread": "$thread"}, Until: []string{finished},
		Changes: "thread.get thread.list thread.transcript", Later: "thread.get thread.list thread.mcp thread.transcript"},
	{Name: "pr.ask", Args: Args{"repo": "o/web", "number": 2, "question": "Why?"}, Makes: ids{"thread": "id"}, Until: []string{finished, linked},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "pr.explain", Args: Args{"repo": "o/web", "number": 2}, Makes: ids{"thread": "id"}, Until: []string{finished, linked},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "pr.fix.findings", Args: Args{"repo": "o/web", "number": 90}, Makes: ids{"thread": "id"}, Until: []string{finished, linked},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "thread.unsnooze", Args: Args{"id": "$thread"}, Before: steps{
		with("thread.snooze", Args{"id": "$thread", "until-pr": "o/web#90", "on": "closed"}, nil), with("pr.close", Args{"repo": "o/web", "number": 90}, nil), wait(`thread.get {"id":"$thread"} has snooze ended`),
	},
		Changes: "thread.get thread.list"},
}
