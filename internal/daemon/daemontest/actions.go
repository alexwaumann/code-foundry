package daemontest

import (
	"bytes"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/skill/marketplace/marketplacetest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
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
	// Until is when that work is over: "thread.list {…} has text", each, "has another text" if
	// it may have that text already, or "lacks text" once it is gone. One that is so before the
	// action, of a resource that the action has not changed by its reply, waits for nothing and
	// is refused.
	Until []string
	// Shows is what the page shows by the time that the action resolves: "thread.list {…} has
	// text", or "lacks text". What a thread needs the user for (pageapi.ThreadSummary.Needs) is
	// held to it, so that a page that answers or marks a thread reads its own write.
	Shows []string
}

// watched is what the page watches, each as soon as there is what it names.
var watched = []string{
	`action.list {"action":"$action"}`,
	`action.list {"project":"$project"}`,
	`action.output {"run":"$run"}`,
	`action.runs {"project":"$project"}`,
	`action.runs {"run":"$run"}`,
	`artifact.list`,
	`backdrop.list`,
	`app.status`,
	`command.list`,
	`dictation.status`,
	`dictation.vocabulary.list`,
	`ember.followup.list`,
	`ember.memory.list`,
	`ember.request.list`,
	`ember.request.messages`,
	`ember.status`,
	`ember.task.list`,
	`ember.task.list {"task":["$task"]}`,
	`ember.task.versions {"id":"$task"}`,
	`diff.get {"project":"$project","worktree":"$worktree"}`,
	`diff.file {"project":"$project","worktree":"$worktree","side":"working","path":"b.txt"}`,
	`file.stat {"path":"$file"}`,
	`git.branch.list {"project":"$project"}`,
	`layout.get`,
	`mcp.list {"thread":"$thread"}`,
	`memory.list`,
	`notification.list {"notification":"$notification"}`,
	`notification.list {"closed":50}`,
	`plugin.list`,
	`plugin.list {"plugin":"$plugin"}`,
	`plugin.logs {"plugin":"$plugin"}`,
	`command.list {"menu":"thread","thread":"$thread"}`,
	`command.list {"menu":"pr","repo":"o/web","number":$pr}`,
	`pr.get {"repo":"o/web","number":$pr}`,
	`pr.get {"repo":"o/web","number":$pr} select pullRequest`,
	`pr.get {"repo":"o/web","number":$pr} select pullRequest commit`,
	`pr.list`,
	`pr.list {"repo":"o/web","branch":"$branch"}`,
	`pr.list {"relation":"project"}`,
	`plugin.search`,
	`pr.reviewers {"repo":"o/web","number":$pr}`,
	`project.list`,
	`project.list {"project":"$project"}`,
	`project.list select items.name`,
	`request.list`,
	`search.list`,
	`search.list {"search":"$search"}`,
	`settings.get`,
	`settings.get {"keys":["appearance.theme_dark"]}`,
	`skill.list`,
	`skill.search`,
	`skill.search {"query":"haiku"}`,
	`terminal.list`,
	`terminal.list {"terminal":"$terminal"}`,
	`terminal.text {"terminal":"$terminal"}`,
	`theme.list`,
	`theme.list {"theme":"$theme"}`,
	`thread.agents {"thread":"$thread"}`,
	`thread.list`,
	`thread.list {"thread":["$thread"]}`,
	`thread.list {"removed":"only"}`,
	`thread.read {"thread":"$thread"}`,
	`thread.subscriptions {"thread":"$thread"}`,
	// The thread that another one works for.
	`thread.list {"thread":["$lead"]}`,
	`thread.read {"thread":"$lead"}`,
	`thread.read {"thread":"$ember"}`,
	`thread.subscriptions {"thread":"$lead"}`,
	// A thread that is being set up. Its mcp.list is not here: a read of it waits until
	// Claude has started.
	`worktree.list {"thread":"$setup"}`,
	`thread.list {"thread":["$setup"]}`,
	`thread.read {"thread":"$setup"}`,
	`thread.subscriptions {"thread":"$setup"}`,
	`usage.get {"thread":"$setup"}`,
	`usage.get {"thread":"$thread"}`,
	`undo.list`,
	`workspace.list`,
	`workspace.list {"workspace":"$workspace"}`,
	`worktree.list`,
	`worktree.list {"project":"$project"}`,
	`worktree.list {"project":"$project","worktree":"$worktree"}`,
	`worktree.list {"project":"$project","worktree":"$worktree"} select items.operations.output`,
	`worktree.list {"thread":"$thread"}`,
}

// window arranges a space of terminals' tabs, as a page does that the user clicked in. Where it
// opens one, the user's own terminal.new does, whose tab is there when it resolves.
var window = []Action{
	{Name: "space.new", Args: Args{"name": "Work"}, Makes: ids{"space": "spaceId"},
		Changes: "layout.get"},
	{Name: "space.rename", Args: Args{"space": "$space", "name": "Play"},
		Changes: "layout.get"},
	{Name: "space.move", Args: Args{"space": "$space", "index": 1},
		Changes: "layout.get"},
	{Name: "space.focus", Args: Args{"index": 2},
		Changes: "layout.get"},
	{Name: "space.focus", Args: Args{"space": "$space"},
		Changes: "layout.get"},
	{Name: "tab.rename", Args: Args{"tab": "$tab", "name": "Cat"}, Before: steps{
		with("terminal.new", Args{"no-thread": true, "argv": "cat"}, nil),
		with("layout.get", Args{"space": "$space"}, ids{"tab": "spaces.root.tabs.id", "pane": "spaces.root.id", "terminal": "spaces.root.tabs.terminalId"}),
	},
		Changes: "layout.get"},
	{Name: "tab.move", Args: Args{"tab": "$tab", "edge": "right"}, Before: steps{with("terminal.new", Args{"no-thread": true, "argv": "cat"}, nil)}, Makes: ids{"right": "paneId"},
		Changes: "layout.get"},
	{Name: "pane.resize", Args: Args{"pane": "$right", "size": "0.3"},
		Changes: "layout.get"},
	{Name: "pane.focus", Args: Args{"pane": "$pane"},
		Changes: "layout.get"},
	{Name: "tab.focus", Args: Args{"tab": "$tab"},
		Changes: "layout.get"},
	{Name: "pane.collapse", Args: Args{"pane": "$right", "on": true},
		Changes: "layout.get"},
	{Name: "pane.collapse", Args: Args{"pane": "$right", "on": false},
		Changes: "layout.get"},
	{Name: "pane.move", Args: Args{"pane": "$right", "direction": "left"},
		Changes: "layout.get"},
	// The user closes it, and so the page may open it again. A terminal's tab that closes ends
	// its terminal, and one that opens again starts a fresh shell for its tab, after the reply:
	// each waits until that is done, which on a busy machine is well after the page is quiet.
	{Name: "tab.close", User: true, Args: Args{"tab": "$tab"}, Until: []string{gone},
		Changes: "layout.get", Later: "terminal.list terminal.text"},
	{Name: "tab.reopen", Args: Args{"space": "$space"}, Until: []string{`layout.get lacks $terminal`, `terminal.list has another "state":"running"`},
		Changes: "layout.get", Later: "layout.get terminal.list"},
	{Name: "tab.close", Args: Args{"tab": []string{"$tab"}}, Before: steps{terminalIn("tab")}, Until: []string{gone},
		Changes: "layout.get", Later: "terminal.list terminal.text"},
	{Name: "pane.close", Args: Args{"pane": "$pane"}, Before: steps{terminalIn("pane")}, Until: []string{gone},
		Changes: "layout.get", Later: "terminal.list terminal.text"},
	{Name: "space.remove", Args: Args{"space": "$space"},
		Changes: "layout.get"},
}

// gone is when terminal $terminal has ended and gone.
const gone = `terminal.list {"terminal":"$terminal"} has not-found`

// terminalIn makes $terminal the terminal of tab $id, or of the first tab of pane $id, as
// layout.get has it now.
func terminalIn(id string) step {
	return func(t *testing.T, w *world) {
		t.Helper()
		var layout pageapi.Layout
		if err := json.Unmarshal([]byte(w.command(t, true, "layout.get", nil)), &layout); err != nil {
			t.Fatal(err)
		}
		var in func(n *pageapi.LayoutNode) string
		in = func(n *pageapi.LayoutNode) string {
			for _, tb := range n.Tabs {
				if tb.ID == w.ids[id] || n.ID == w.ids[id] {
					return tb.TerminalID
				}
			}
			for i := range n.Children {
				if found := in(&n.Children[i]); found != "" {
					return found
				}
			}
			return ""
		}
		for _, sp := range layout.Spaces {
			if sp.Root != nil {
				if found := in(sp.Root); found != "" {
					w.ids["terminal"] = found
					return
				}
			}
		}
		t.Fatalf("layout.get has no terminal in %s", w.ids[id])
	}
}

// look has the daemon look at what a step did by hand in a checkout, which it would hear of
// from the file system at some time.
var look = with("git.fetch", Args{"project": "$project"}, nil)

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
	return with(resource, nil, ids{id: path})
}

// wait waits until the page shows it: see Action.Until.
func wait(until string) step {
	return func(t *testing.T, w *world) { t.Helper(); w.open(t); w.comes(t, until, nil) }
}

// picture is a PNG in the root, for a backdrop.
func picture(id string) step {
	return func(t *testing.T, w *world) {
		t.Helper()
		var b bytes.Buffer
		if err := png.Encode(&b, image.NewGray(image.Rect(0, 0, 4, 3))); err != nil {
			t.Fatal(err)
		}
		w.Write(t, id+".png", b.String(), 0o600)
		w.ids[id] = w.Root + "/" + id + ".png"
	}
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
	finished  = `thread.list {"thread":["$thread"]} has "statusReason":"finished"`
	idle      = `thread.list {"thread":["$thread"]} has "status":"idle"`
	saved     = `usage.get {"thread":"$thread"} has 777`
	regrouped = `thread.read {"thread":"$thread"} has another Restarted Claude with the new project list`
	rethinks  = `thread.read {"thread":"$thread"} has another Set reasoning to`
	restarted = `thread.read {"thread":"$thread"} has another "Restarted Claude"`
	resumed   = `thread.list has another "status":"idle"`
	attention = `thread.list {"thread":["$thread"]} has "status":"attention"`
	asks      = `thread.list {"thread":["$thread"]} has "requestId"`
	// What the thread needs the user for: a turn not seen, an answer, a request of the app's own.
	needsLook     = `thread.list {"thread":["$thread"]} has "needs":"done"`
	needsAnswer   = `thread.list {"thread":["$thread"]} has "needsAnswer":true`
	answered      = `thread.list {"thread":["$thread"]} lacks "needsAnswer"`
	needsRequest  = `thread.list {"thread":["$thread"]} has "needs":"request"`
	requestIsDone = `thread.list {"thread":["$thread"]} lacks "needs":"request"`
	// What the thread says to the two wakes of a request, each from its own capture: the items
	// of one that is played twice have the same ids.
	heardNo  = `thread.read {"thread":"$thread"} has Order from Sun`
	heardYes = `thread.read {"thread":"$thread"} has Invalid API key`
	asked    = `thread.read {"thread":"$lead"} has asks you something`
	heard    = `thread.read {"thread":"$ember"} has another "kind":"turn-end"`
	linked   = `thread.list {"thread":["$thread"]} has "linkedPullRequests":[{`
	ready    = `plugin.logs {"plugin":"$plugin"} has another ready: `
	running  = `plugin.list {"plugin":"$plugin"} has "state":"running"`
	fetching = `thread.list {"thread":["$setup"]} has "state":"running"`
	// noCards: none is shown. The closed ones are in an items of their own, so what follows the list
	// is part of it.
	noCards  = `notification.list {"closed":50} has "items":[],"unseen":`
	canceled = `thread.list {"thread":["$setup"]} has "phase":"cancelled"`
	// The daemon notes that a setup script has run only after its terminal says that it exited.
	setUp = `skill.list has "setupScript":"install.sh"}`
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
		Changes: "project.list worktree.list"},
	{Name: "project.add", Args: Args{"path": "$lib"}, Makes: ids{"second": "id"}, Before: steps{repo("lib")},
		Changes: "project.list worktree.list"},
	{Name: "workspace.new", Args: Args{"name": "Both", "projects": []string{"$project", "$second"}}, Makes: ids{"workspace": "id"},
		Changes: "workspace.list"},
	{Name: "thread.new", Args: Args{"project": "$project", "prompt": "Hello", "name": "First"}, Before: steps{claude("text-table.jsonl", "text-table.jsonl", "interrupt-pending.jsonl", "ask.jsonl"), keeps},
		Makes: ids{"thread": "thread.id"}, Until: []string{finished, saved},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "thread.fork", Args: Args{"thread": "$thread", "name": "Fork"}, Makes: ids{"fork": "id"}, Until: []string{resumed},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "thread.send", Args: Args{"thread": "$thread", "text": "Once more"}, Until: []string{finished},
		Changes: "thread.list thread.read", Later: "mcp.list thread.list thread.read"},
	{Name: "thread.send", Args: Args{"thread": "$thread", "text": "Write"}, Until: []string{asks, attention},
		Changes: "thread.list thread.read", Later: "mcp.list thread.list thread.read"},
	{Name: "thread.interrupt", Args: Args{"thread": "$thread"}, Until: []string{idle},
		Later: "thread.list thread.read"},
	{Name: "thread.unread", Args: Args{"thread": []string{"$thread"}}, Shows: []string{needsLook},
		Changes: "thread.list"},
	{Name: "thread.send", Args: Args{"thread": "$thread", "text": "Ask"}, Until: []string{asks, attention, needsAnswer},
		Changes: "thread.list thread.read", Later: "mcp.list thread.list thread.read"},
	{Name: "thread.respond", Args: Args{"thread": "$thread", "answer": "Red"}, Until: []string{finished}, Shows: []string{answered},
		Changes: "thread.list thread.read", Later: "thread.list thread.read"},
	{Name: "thread.rename", Args: Args{"thread": "$thread", "name": "Second"},
		Changes: "thread.list undo.list"},
	{Name: "thread.edit", Args: Args{"thread": "$thread", "addLabel": []string{"red"}},
		Changes: "thread.list undo.list"},
	{Name: "thread.pin", Args: Args{"thread": "$thread", "pinned": true},
		Changes: "thread.list undo.list"},
	{Name: "thread.edit", Args: Args{"thread": "$thread", "budget": "5"},
		Changes: "thread.list undo.list"},
	{Name: "thread.edit", Args: Args{"thread": "$thread", "model": "claude-haiku-5-5[1m]"},
		Changes: "thread.list undo.list"},
	{Name: "thread.edit", Args: Args{"thread": "$thread", "permission": "supervised"},
		Changes: "thread.list undo.list"},
	{Name: "thread.edit", Args: Args{"thread": "$thread", "effort": "high"}, Until: []string{rethinks},
		Changes: "thread.list undo.list", Later: "thread.list thread.read"},
	{Name: "thread.report", Args: Args{"thread": "$thread", "status": "progress", "summary": "Half"},
		Changes: "thread.list"},
	{Name: "notification.post", Args: Args{"thread": "$thread", "title": "Look"},
		Changes: "notification.list"},
	{Name: "thread.subscribe", Args: Args{"thread": "$thread", "at": "2099-01-01T00:00:00Z"}, Makes: ids{"subscription": "subscription.id"},
		Changes: "thread.subscriptions"},
	{Name: "thread.unsubscribe", Args: Args{"thread": "$thread", "subscription": []string{"$subscription"}},
		Changes: "thread.subscriptions"},
	{Name: "thread.subscribe", Args: Args{"thread": "$thread", "at": "2099-01-01T00:00:00Z"},
		Changes: "thread.subscriptions"},
	{Name: "thread.unsubscribe", Args: Args{"thread": "$thread", "all": true},
		Changes: "thread.subscriptions"},
	{Name: "thread.snooze", Args: Args{"thread": []string{"$thread"}, "at": "2099-01-01T00:00:00Z"},
		Changes: "layout.get thread.list undo.list"},
	{Name: "thread.snooze", Args: Args{"thread": []string{"$thread"}, "snoozed": false},
		Changes: "layout.get thread.list undo.list"},
	{Name: "thread.snooze", Args: Args{"thread": []string{"$thread"}},
		Changes: "layout.get thread.list undo.list"},
	{Name: "thread.edit", Args: Args{"thread": "$thread", "workspace": "$workspace"},
		Changes: "thread.list undo.list worktree.list"},
	{Name: "thread.project.add", Args: Args{"thread": "$thread", "project": "$second"}, Until: []string{regrouped},
		Changes: "thread.list thread.read undo.list worktree.list", Later: "thread.read"},
	{Name: "thread.move", Args: Args{"thread": "$thread", "project": "$second"}, Until: []string{`thread.list {"thread":["$thread"]} has "worktreePath":"$lib"`},
		Changes: "thread.list", Later: "thread.list worktree.list"},
	{Name: "thread.project.remove", Args: Args{"thread": "$thread", "project": "$project"}, Until: []string{regrouped},
		Changes: "thread.list thread.read undo.list worktree.list", Later: "thread.read"},
	{Name: "mcp.list", Args: Args{"thread": "$thread", "fresh": true},
		Changes: "mcp.list"},
	{Name: "thread.compact", Args: Args{"thread": "$thread"}, Until: []string{noCards},
		Changes: "layout.get thread.list thread.read", Later: "mcp.list notification.list thread.list thread.read"},
	{Name: "thread.restart", Args: Args{"thread": "$thread"}, Until: []string{restarted},
		Later: "thread.read"},
	{Name: "thread.rename", Args: Args{"thread": "$thread", "auto": true},
		Changes: "thread.list undo.list"},
	{Name: "terminal.new", Args: Args{"cwd": "$app"}, Makes: ids{"terminal": "id"}, Until: []string{`terminal.text {"terminal":"$terminal"} has $`},
		Changes: "layout.get terminal.list"},
	{Name: "terminal.quick", Args: Args{"thread": "$thread", "open": true},
		Changes: "layout.get terminal.list"},
	{Name: "artifact.attach", Args: Args{"path": []string{"$page"}, "thread": "$thread"}, Before: steps{folder("page", "page.html")}, Makes: ids{"artifact": "artifact.id"},
		Changes: "artifact.list thread.read"},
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
		Changes: "artifact.list layout.get"},
	{Name: "page.export", Args: Args{"path": "$opened", "to": "$file"}, Before: steps{folder("file", "exported.html")},
		Changes: "file.stat"},
	{Name: "thread.visual.add", Args: Args{"html": "<b>hi</b>", "thread": "$thread"},
		Changes: "thread.read"},
	{Name: "file.write", Args: Args{"path": "$file", "text": "a"}, Before: steps{folder("file", "lib/out.csv")}, Makes: ids{"etag": "etag"},
		Changes: "file.stat worktree.list"},
	// The file is new to Git still: what Git says of it stays the same.
	{Name: "file.write", Args: Args{"path": "$file", "text": "b", "etag": "$etag"},
		Changes: "file.stat"},
	{Name: "tab.rename", Args: Args{"tab": "$tab", "name": "Third"}, Before: steps{with("thread.open", Args{"thread": "$thread"}, nil), with("layout.get", Args{"thread": "$thread"}, ids{"tab": "spaces.root.children.tabs.id"})},
		Changes: "thread.list undo.list"},
	{Name: "tab.rename", Args: Args{"tab": "$tab", "auto": true},
		Changes: "thread.list undo.list"},
	// Claude still works on the /compact that thread.compact sent: archiving ends that turn.
	{Name: "thread.archive", Args: Args{"thread": "$thread"},
		Changes: "layout.get terminal.list thread.list thread.read undo.list"},
	{Name: "thread.archive", Args: Args{"thread": "$thread", "archived": false},
		Changes: "thread.list"},
	{Name: "thread.new", Args: Args{"noProject": true, "prompt": "Hello", "name": "Loose"}, Before: steps{claude("text-table.jsonl")}, Makes: ids{"thread": "thread.id"}, Until: []string{finished},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "thread.move", Args: Args{"thread": "$thread", "project": "$project"},
		Changes: "thread.list thread.read worktree.list"},
	{Name: "space.remove", Args: Args{"space": "$space", "archive": true}, Before: steps{with("space.new", Args{"name": "Work"}, ids{"space": "spaceId"}), with("thread.space.move", Args{"thread": "$thread", "space": "$space"}, nil)},
		Changes: "layout.get thread.list undo.list"},
	{Name: "thread.new", Args: Args{"like": "$thread"}, Makes: ids{"like": "thread.id"}, Until: []string{resumed},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "thread.remove", User: true, Args: Args{"thread": "$thread"},
		Changes: "command.list mcp.list thread.agents thread.list thread.read thread.subscriptions usage.get worktree.list"},
	// A thread that works on, with a child.
	{Name: "thread.new", Args: Args{"project": "$project", "prompt": "Hello", "name": "Lead"}, Before: steps{claude("interrupt-pending.jsonl")}, Makes: ids{"thread": "thread.id", "lead": "thread.id"}, Until: []string{asks, attention},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "mcp.reconnect", Args: Args{"thread": "$thread", "server": "broken"},
		Changes: "mcp.list"},
	{Name: "thread.send", Args: Args{"thread": "$thread", "text": "Wait"}, Makes: ids{"message": "item.id"},
		Changes: "thread.read"},
	{Name: "thread.message.cancel", Args: Args{"thread": "$thread", "message": "$message"},
		Changes: "thread.read"},
	{Name: "thread.new", Args: Args{"project": "$project", "prompt": "Hello", "name": "Worker", "createdBy": "$lead"}, Before: steps{claude("ask.jsonl")}, Makes: ids{"thread": "thread.id"}, Until: []string{asks, attention},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "thread.pass-up", As: "$lead", Args: Args{"thread": "$thread"},
		Changes: "thread.list thread.read"},
	// It opens what another thread made, and links it.
	{Name: "artifact.open", As: "$lead", Args: Args{"artifact": "$artifact"},
		Changes: "artifact.list layout.get"},
	{Name: "file.open", As: "$lead", Args: Args{"path": "$opened"},
		Changes: "artifact.list layout.get"},
	{Name: "artifact.open", As: "$lead", Args: Args{"artifact": "$notes", "version": 2},
		Changes: "artifact.list layout.get"},
	{Name: "artifact.delete", Args: Args{"artifact": "$notes"},
		Changes: "artifact.list"},
	// A thread's theme, whose card offers its undo, and the user's press of it.
	{Name: "theme.save", As: "$lead", Args: Args{"data": strings.Replace(myTheme, `"id":"mine","name":"Mine"`, `"id":"leads","name":"Lead's"`, 1), "apply": true},
		Changes: "settings.get theme.list thread.read undo.list"},
	{Name: "undo.run", Args: Args{"undo": "$undo"}, Before: steps{read("undo", "undo.list", "items.undoId")},
		Changes: "settings.get theme.list thread.read undo.list"},
	{Name: "thread.respond", Args: Args{"thread": "$thread", "answer": "Red"}, Until: []string{finished},
		Changes: "thread.list thread.read", Later: "thread.list thread.read"},
	// The lead gets the question with its other wakes, once it can take one.
	{Name: "thread.ask", Args: Args{"thread": "$thread", "question": "Which?", "assuming": "Red"}, Until: []string{asked},
		Later: "thread.read"},
	{Name: "thread.send", Args: Args{"thread": "$lead", "text": "Wait more"}, Makes: ids{"message": "item.id"}, Before: steps{func(_ *testing.T, w *world) { w.ids["thread"] = w.ids["lead"] }},
		Changes: "thread.read"},
	{Name: "thread.restart", Args: Args{"thread": "$thread"}, Before: steps{claude("text-table.jsonl")}, Until: []string{restarted},
		Later: "thread.list thread.read"},
	{Name: "thread.message.resend", User: true, Args: Args{"thread": "$thread", "message": "$message"}, Until: []string{finished},
		Changes: "thread.list thread.read", Later: "mcp.list thread.list thread.read"},
	// A setup whose fetch waits for a remote that says nothing.
	{Name: "thread.new", User: true, Args: Args{"project": "$second", "prompt": "Hello", "name": "Slow", "new-worktree": true, "background-setup": true}, Before: steps{git("lib", "config", "remote.origin.uploadpack", "cat -")},
		Makes: ids{"setup": "thread.id"}, Until: []string{fetching},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "thread.interrupt", Args: Args{"thread": "$setup"}, Until: []string{canceled},
		Changes: "thread.list thread.read"},
	{Name: "thread.restart", Args: Args{"thread": "$setup"}, Until: []string{fetching},
		Changes: "thread.list thread.read", Later: "thread.list"},
	{Name: "thread.interrupt", Args: Args{"thread": "$setup"}, Until: []string{canceled},
		Changes: "thread.list thread.read"},
	{Name: "thread.setup.discard", User: true, Args: Args{"thread": "$setup"},
		Changes: "thread.list thread.read thread.subscriptions usage.get worktree.list"},
	// A thread's command that waits for the user: denied, and allowed.
	{Name: "thread.new", Args: Args{"project": "$project", "prompt": "Hello", "name": "Asker"}, Before: steps{claude("image.jsonl", "text-table.jsonl", "api-error.jsonl")}, Makes: ids{"thread": "thread.id"}, Until: []string{finished},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "terminal.new", As: "$thread", Asks: true, Args: Args{"run": "echo made", "reason": "to try"}, Makes: ids{"request": "requestId"}, Shows: []string{needsRequest},
		Changes: "request.list thread.list thread.read"},
	{Name: "request.answer", User: true, Args: Args{"id": "$request", "decision": "deny", "message": "not now"}, Until: []string{heardNo, finished}, Shows: []string{requestIsDone},
		Changes: "request.list thread.list thread.read", Later: "mcp.list thread.list thread.read"},
	{Name: "terminal.new", As: "$thread", Asks: true, Args: Args{"run": "echo made", "reason": "to try"}, Makes: ids{"request": "requestId"}, Shows: []string{needsRequest},
		Changes: "request.list thread.list thread.read"},
	{Name: "request.answer", User: true, Args: Args{"id": "$request", "decision": "allow"}, Until: []string{heardYes, attention}, Shows: []string{requestIsDone},
		Changes: "request.list thread.list thread.read", Later: "layout.get request.list terminal.list thread.list thread.read"},
}

var projects = []Action{
	{Name: "project.add", Args: Args{"path": "$app"}, Makes: ids{"project": "id"}, Before: steps{repo("app"), folder("worktree", "app")},
		Changes: "project.list worktree.list"},
	{Name: "project.rename", Args: Args{"project": "$project", "name": "App"},
		Changes: "project.list undo.list"},
	{Name: "project.edit", User: true, Args: Args{"project": "$project", "include-ignored": ".env"},
		Changes: "project.list undo.list"},
	// The newest undo is that of the edit before.
	{Name: "undo.run", Args: Args{"undo": "$undo"}, Before: steps{read("undo", "undo.list", "items.undoId")},
		Changes: "project.list undo.list"},
	{Name: "git.fetch", Args: Args{"project": "$project"}, Meanwhile: steps{git("app", "branch", "by-hand")},
		Changes: "diff.get git.branch.list worktree.list"},
	{Name: "worktree.new", Args: Args{"project": "$project", "branch": "side"}, Makes: ids{"side": "path"},
		Changes: "diff.get git.branch.list worktree.list"},
	{Name: "worktree.delete", Args: Args{"worktree": "$side", "deleteBranch": true, "force": true},
		Changes: "diff.get git.branch.list worktree.list"},
	{Name: "git.branch.delete", User: true, Args: Args{"project": "$project", "branch": "by-hand", "force": true},
		Changes: "diff.get git.branch.list undo.list"},
	// The newest undo is the delete's: the branch comes back (git.branch.restore, its way back).
	{Name: "undo.run", Args: Args{"undo": "$undo"}, Before: steps{read("undo", "undo.list", "items.undoId")},
		Changes: "diff.get git.branch.list undo.list"},
	{Name: "worktree.new", Args: Args{"project": "$project", "branch": "side"}, Makes: ids{"side": "path"},
		Changes: "diff.get git.branch.list worktree.list"},
	{Name: "worktree.cleanup", Args: Args{"project": "$project"}, Before: steps{
		commitIn("side", "side"), func(t *testing.T, w *world) {
			t.Helper()
			w.Git(t, "app", "merge", "-q", "side")
			w.Git(t, "app", "push", "-q")
		}, look,
	},
		Changes: "worktree.list"},
	{Name: "git.fetch", Args: Args{"worktree": "$worktree"}, Before: steps{
		git("", "clone", "-q", "app.git", "other"), file("other/b.txt", "two\n"), git("other", "add", "."), git("other", "commit", "-qm", "two"), git("other", "push", "-q"),
	}, Makes: ids{"operation": "id"},
		Changes: "diff.get git.branch.list worktree.list"},
	{Name: "git.pull", Args: Args{"worktree": "$worktree"},
		Changes: "diff.file diff.get git.branch.list worktree.list"},
	{Name: "git.push", Args: Args{"worktree": "$worktree"}, Before: steps{git("app", "commit", "-q", "--allow-empty", "-m", "three"), look},
		Changes: "diff.get git.branch.list worktree.list"},
	{Name: "action.add", User: true, Args: Args{"project": "$project", "name": "Say", "command": "echo hello"}, Makes: ids{"action": "id"},
		Changes: "action.list"},
	{Name: "action.edit", User: true, Args: Args{"project": "$project", "action": "$action", "command": "echo hello again"},
		Changes: "action.list"},
	{Name: "action.run", Args: Args{"action": "$action", "mode": "background", "wait": true, "worktree": "$app"}, Makes: ids{"run": "id"},
		Changes: "action.list action.runs"},
	{Name: "action.edit", User: true, Args: Args{"project": "$project", "action": "$action", "command": "sleep 600"},
		Changes: "action.list"},
	{Name: "action.run", Args: Args{"action": "$action", "mode": "background", "worktree": "$app"}, Makes: ids{"run": "id"},
		Changes: "action.list action.runs"},
	{Name: "action.stop", Args: Args{"run": "$run"}, Until: []string{`action.runs {"run":"$run"} has "endedAt"`},
		Later: "action.output action.runs"},
	{Name: "action.remove", User: true, Args: Args{"project": "$project", "action": "$action"},
		Changes: "action.list"},
	{Name: "project.new", Args: Args{"name": "fresh"}, Makes: ids{"fresh": "id"},
		Changes: "project.list worktree.list"},
	{Name: "project.delete", User: true, Args: Args{"project": "$fresh"},
		Changes: "project.list undo.list worktree.list"},
	{Name: "project.add", Args: Args{"path": "$plain"}, Makes: ids{"plain": "id"}, Before: steps{file("plain/a.txt", ""), folder("plain", "plain")},
		Changes: "project.list worktree.list"},
	{Name: "git.init", Args: Args{"project": "$plain"},
		Changes: "project.list worktree.list"},
	{Name: "workspace.new", Args: Args{"name": "Both", "projects": []string{"$project"}, "root": "$many"}, Makes: ids{"workspace": "id"}, Before: steps{folder("many", "many"), file("many/x/a.txt", ""), folder("empty", "empty"), file("empty/a.txt", "")},
		Changes: "workspace.list"},
	{Name: "workspace.rename", Args: Args{"name": "All", "workspace": "$workspace"},
		Changes: "undo.list workspace.list"},
	{Name: "workspace.edit", Args: Args{"name": "Many", "addProject": []string{"$plain"}, "primary": "$plain", "workspace": "$workspace"},
		Changes: "undo.list workspace.list"},
	{Name: "workspace.edit", Args: Args{"root": "$empty", "workspace": "$workspace"},
		Changes: "undo.list workspace.list"},
	{Name: "workspace.edit", User: true, Args: Args{"remove-project": "$plain", "workspace": "$workspace"},
		Changes: "undo.list workspace.list"},
	// The newest undo is that of the edit before.
	{Name: "undo.run", Args: Args{"undo": "$undo"}, Before: steps{read("undo", "undo.list", "items.undoId")},
		Changes: "undo.list workspace.list"},
	{Name: "workspace.remove", User: true, Args: Args{"workspace": "$workspace"},
		Changes: "undo.list workspace.list"},
	// A workspace without a root: its folder goes to the Trash, and the remove's undo brings it
	// back from there (workspace.restore, its way back).
	{Name: "workspace.new", Args: Args{"name": "Solo", "projects": []string{"$project"}}, Makes: ids{"solo": "id"},
		Changes: "workspace.list"},
	{Name: "workspace.remove", User: true, Args: Args{"workspace": "$solo"},
		Changes: "undo.list workspace.list"},
	{Name: "undo.run", Args: Args{"undo": "$undo"}, Before: steps{read("undo", "undo.list", "items.undoId")},
		Changes: "undo.list workspace.list"},
	{Name: "workspace.remove", User: true, Args: Args{"workspace": "$solo"},
		Changes: "undo.list workspace.list"},
	{Name: "workspace.new", Args: Args{"root": "$many"}, Before: steps{git("many/x", "init", "-q"), git("many/x", "commit", "-q", "--allow-empty", "-m", "one")},
		Changes: "project.list workspace.list worktree.list"},
	{Name: "project.publish", Args: Args{"project": "$plain", "owner": "o", "name": "plain", "visibility": "private"},
		Changes: "project.list worktree.list"},
	{Name: "project.add", Args: Args{"repo": "o/app"},
		Changes: "project.list worktree.list"},
	{Name: "action.add", User: true, Args: Args{"project": "$project", "name": "Kept", "command": "echo kept"},
		Changes: "action.list"},
	{Name: "workspace.new", Args: Args{"name": "Kept", "projects": []string{"$project"}},
		Changes: "workspace.list"},
	{Name: "project.remove", User: true, Args: Args{"project": "$project"},
		Changes: "action.list action.output action.runs diff.file diff.get git.branch.list project.list undo.list workspace.list worktree.list"},
	// The newest undo is the remove's: the project comes back under its id, with its action and
	// its place in the workspace (project.restore, the way back of each).
	{Name: "undo.run", Args: Args{"undo": "$undo"}, Before: steps{read("undo", "undo.list", "items.undoId")},
		Changes: "action.list action.runs diff.file diff.get git.branch.list project.list undo.list workspace.list worktree.list"},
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
	read := w.command(t, true, "ember.task.list", map[string]any{"task": w.ids["task"]})
	done, err := time.Parse(time.RFC3339Nano, at(t, read, "items.updatedAt"))
	if err != nil {
		t.Fatal(err)
	}
	w.ids["receipt"] = w.ids["task"] + "@" + strconv.FormatInt(done.UnixMilli(), 10)
}

// agentSearch starts an agent search and leaves it running, which search.start waits for.
func agentSearch(t *testing.T, w *world) {
	t.Helper()
	if err := os.Remove(filepath.Join(w.Claude, "token-search")); err != nil && !errors.Is(err, fs.ErrNotExist) {
		t.Fatal(err) // of the search before it
	}
	js, err := invoke(t, w.Client, &v1.InvokeCommandRequest{Name: "search.start", Context: &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI}},
		map[string]any{"question": "Which?", "wait": false})
	if err != nil {
		t.Fatal(err)
	}
	var e pageapi.SearchEntry
	if err := json.Unmarshal([]byte(js), &e); err != nil {
		t.Fatal(err)
	}
	w.ids["search"] = e.ID
}

const myTheme = `{"id":"mine","name":"Mine","scheme":"dark","base":{"canvas":"#04070c","surface":"#0d1117","text":"#e6edf3","accent":"#4493f8",
	"success":"#56d364","warning":"#e3b341","error":"#ffa198","info":"#79c0ff","highlight":"#d2a8ff","terminal":{"foreground":"#e6edf3",
	"cursor":"#2f81f7","cursorText":"#6fc1ff","selection":"#e6edf3","ansi":["#484f58","#ff7b72","#3fb950","#d29922","#58a6ff","#bc8cff",
	"#39c5cf","#b1bac4","#6e7681","#ffa198","#56d364","#e3b341","#79c0ff","#d2a8ff","#56d4dd","#ffffff"]}}}`

var app = []Action{
	{Name: "memory.add", Args: Args{"text": "Likes tables"}, Makes: ids{"memory": "entry.id"},
		Changes: "memory.list"},
	{Name: "memory.remove", Args: Args{"id": "$memory"},
		Changes: "memory.list"},
	{Name: "memory.add", Args: Args{"text": "Likes lists"},
		Changes: "memory.list"},
	{Name: "memory.remove", User: true, Args: Args{"all": true},
		Changes: "memory.list"},
	{Name: "settings.set", User: true, Args: Args{"key": "threads.default_effort", "value": "high"},
		Changes: "settings.get"},
	{Name: "settings.set", User: true, Args: Args{"key": "threads.default_effort\nappearance.font_size", "value": "low\n15"},
		Changes: "settings.get"},
	{Name: "settings.reset", User: true, Args: Args{"key": "threads.default_effort"},
		Changes: "settings.get"},
	{Name: "backdrop.import", User: true, Args: Args{"path": "$picture"}, Before: steps{picture("picture")}, Makes: ids{"backdrop": "name"},
		Changes: "backdrop.list settings.get"},
	{Name: "backdrop.remove", User: true, Args: Args{"name": "$backdrop"},
		Changes: "backdrop.list settings.get"},

	{Name: "notification.post", Args: Args{"title": "Hello", "key": "hello"}, Makes: ids{"notification": "notification.id"},
		Changes: "notification.list"},
	{Name: "notification.seen", User: true, Args: Args{"notification": "$notification"},
		Changes: "notification.list"},
	{Name: "notification.snooze", Args: Args{"notification": "$notification", "until": "2099-01-01T00:00:00Z"},
		Changes: "notification.list"},
	{Name: "notification.withdraw", Args: Args{"key": "hello"},
		Changes: "notification.list"},
	{Name: "notification.post", Args: Args{"title": "Hello again", "key": "again"}, Makes: ids{"notification": "notification.id"},
		Changes: "notification.list"},
	{Name: "notification.dismiss", Args: Args{"notification": []string{"$notification"}},
		Changes: "notification.list"},
	{Name: "notification.post", Args: Args{"title": "Hello once more", "key": "more"},
		Changes: "notification.list"},
	{Name: "notification.dismiss", Args: Args{"all": true},
		Changes: "notification.list"},
	{Name: "theme.open", Args: Args{"theme": "dracula"}, Makes: ids{"theme": "theme"},
		Changes: "settings.get theme.list"},
	{Name: "theme.set", Args: Args{"theme": "$theme"},
		Changes: "settings.get theme.list"},
	{Name: "theme.set", Args: Args{"theme": "solarized-light"},
		Changes: "settings.get theme.list"},
	{Name: "settings.set", Args: Args{"key": []string{"appearance.theme"}, "value": []string{"dark"}},
		Changes: "settings.get theme.list"},
	{Name: "settings.reset", Args: Args{"key": "appearance.theme_dark"},
		Changes: "settings.get theme.list"},
	{Name: "theme.delete", Args: Args{"theme": "$theme"},
		Changes: "settings.get theme.list"},
	{Name: "search.record", User: true, Args: Args{"query": "table", "hits": 3}, Makes: ids{"search": "id"},
		Changes: "search.list"},
	{Name: "search.remove", Args: Args{"search": "$search"},
		Changes: "search.list"},
	{Name: "search.record", User: true, Args: Args{"query": "table", "hits": 3},
		Changes: "search.list"},
	{Name: "search.remove", User: true, Args: Args{"all": true},
		Changes: "search.list"},
	{Name: "theme.save", Args: Args{"data": myTheme}, Makes: ids{"theme": "theme.id", "version": "theme.version"},
		Changes: "settings.get theme.list"},
	{Name: "theme.save", Args: Args{"data": strings.ReplaceAll(myTheme, "#04070c", "#000000")},
		Changes: "theme.list"},
	{Name: "theme.restore", Args: Args{"theme": "$theme", "version": "$version"},
		Changes: "theme.list"},
	{Name: "terminal.new", User: true, Args: Args{"no-thread": true, "argv": "cat"}, Makes: ids{"terminal": "id"},
		Changes: "layout.get terminal.list"},
	// Its tab is closed by the reply.
	{Name: "terminal.remove", Args: Args{"terminal": "$terminal"},
		Changes: "layout.get terminal.list terminal.text"},
	{Name: "terminal.new", User: true, Args: Args{"no-thread": true, "argv": "cat"}, Makes: ids{"terminal": "id"},
		Changes: "layout.get terminal.list"},
	{Name: "terminal.new", User: true, Args: Args{"replace": "$terminal"},
		Changes: "layout.get terminal.list terminal.text"},
	{Name: "terminal.new", Args: Args{"noThread": true}, Makes: ids{"terminal": "id"}, Until: []string{`terminal.text {"terminal":"$terminal"} has $`},
		Changes: "layout.get terminal.list"},
	{Name: "terminal.send", User: true, Args: Args{"terminal": "$terminal", "run": "echo 'a''b'"}, Until: []string{`terminal.text {"terminal":"$terminal"} has ab`},
		Later: "terminal.text"},
	{Name: "plugin.new", User: true, Args: Args{"name": "mine", "from": "file-viewer"}, Makes: ids{"plugin": "plugin.name", "plug": "dir"},
		Changes: "plugin.list"},
	{Name: "plugin.enable", User: true, Args: Args{"plugin": "$plugin"}, Until: []string{ready, running},
		Changes: "command.list plugin.list plugin.logs settings.get", Later: "plugin.list plugin.logs"},
	{Name: "plugin.restart", Args: Args{"plugin": "$plugin"}, Until: []string{ready, running},
		Changes: "plugin.list plugin.logs", Later: "plugin.list plugin.logs"},
	{Name: "plugin.enable", Args: Args{"plugin": "$plugin", "enabled": false},
		Changes: "command.list plugin.list plugin.logs settings.get"},
	{Name: "settings.set", User: true, Args: Args{"key": "plugins.file_view", "value": "plugin.$plugin.file"},
		Changes: "settings.get"},
	// An HTML page's call asks the user (SpeaksForUser), whose yes it is: the user's own here.
	// The File view it was chosen for goes back to the built-in.
	{Name: "plugin.uninstall", User: true, Args: Args{"plugin": "$plugin"},
		Changes: "plugin.list plugin.logs settings.get"},
	{Name: "plugin.install", User: true, Args: Args{"ref": "$plug", "enable": true}, Until: []string{ready, running},
		Changes: "command.list plugin.list plugin.logs settings.get", Later: "plugin.list plugin.logs"},
	{Name: "skill.enable", Args: Args{"skill": "taught", "plugin": "$plugin", "enabled": false}, Before: steps{
		file("taught/plugin.json", `{"name":"taught","version":"0.1.0","protocol":2,"skills":"skills","surfaces":[{"id":"main","title":"Taught","entry":"ui/index.html","scope":"global"}]}`),
		file("taught/ui/index.html", "<!doctype html><title>Taught</title>"),
		file("taught/skills/taught/SKILL.md", "---\ndescription: Use it to test plugin skills.\n---\nSay hello."),
		folder("taught", "taught"), with("plugin.install", Args{"ref": "$taught", "enable": true}, ids{"plugin": "plugin.name"}),
	},
		Changes: "plugin.list plugin.logs"},
	{Name: "skill.enable", Args: Args{"skill": "taught", "plugin": "$plugin"},
		Changes: "plugin.list plugin.logs"},
	{Name: "skill.search", Args: Args{"fresh": true}, Before: steps{market},
		Changes: "skill.search"},
	{Name: "skill.search", Args: Args{"fresh": true}, Meanwhile: steps{skillCommit("another", 1)},
		Changes: "skill.search"},
	{Name: "skill.install", User: true, Args: Args{"skill": "haiku-writer"},
		Changes: "skill.list skill.search"},
	{Name: "skill.enable", Args: Args{"skill": "haiku-writer", "enabled": false},
		Changes: "skill.list skill.search"},
	// A page is asked before it enables or updates a skill (asks_skill.go): the user's own here.
	{Name: "skill.enable", User: true, Args: Args{"skill": "haiku-writer"},
		Changes: "skill.list skill.search"},
	{Name: "skill.update", User: true, Args: Args{"skill": "haiku-writer"}, Before: steps{skillCommit("haiku-writer", 2), with("skill.search", Args{"fresh": true}, nil)},
		Changes: "skill.list skill.search"},
	{Name: "project.add", Args: Args{"path": "$app"}, Makes: ids{"project": "id"}, Before: steps{repo("app")},
		Changes: "project.list worktree.list"},
	{Name: "skill.install", User: true, Args: Args{"skill": "pr-review"},
		Changes: "skill.list skill.search"},
	{Name: "skill.setup", User: true, Args: Args{"skill": "pr-review"}, Before: steps{func(_ *testing.T, w *world) { w.Active = w.ids["app"] }},
		Makes: ids{"terminal": "id"}, Until: []string{`terminal.list {"terminal":"$terminal"} has "state":"exited"`, setUp},
		Changes: "terminal.list", Later: "skill.list skill.search terminal.list"},
	{Name: "terminal.remove", Args: Args{"terminal": "$terminal"},
		Changes: "terminal.list terminal.text"},
	{Name: "skill.uninstall", Args: Args{"skill": "haiku-writer"},
		Changes: "skill.list skill.search"},
	{Name: "search.start", Args: Args{"question": "Which table?"}, Before: steps{claude("text-table.jsonl"), keeps}, Makes: ids{"search": "id"},
		Changes: "search.list"},
	{Name: "search.seen", User: true, Args: Args{"search": "$search"},
		Changes: "search.list"},
	{Name: "search.promote", Args: Args{"search": "$search"}, Until: []string{`thread.list has "statusReason":"finished"`},
		Changes: "search.list thread.list", Later: "thread.list"},
	{Name: "search.report", As: "search", Args: Args{"search": "$search", "thread": "$thread", "item": "#2", "quote": "Order from Sun", "why": "It has one"}, Before: steps{with("thread.new", Args{"prompt": "Warm"}, ids{"thread": "thread.id"}), wait(finished), claude(), agentSearch},
		Changes: "search.list"},
	{Name: "search.seen", User: true, Args: Args{"search": "$search", "hit": 1},
		Changes: "search.list"},
	{Name: "search.stop", Args: Args{"search": "$search"},
		Changes: "search.list"},
	{Name: "search.remove", Args: Args{"search": "$search"},
		Changes: "search.list"},
}

var emberStory = []Action{
	{Name: "project.add", Args: Args{"path": "$app"}, Makes: ids{"project": "id"}, Before: steps{repo("app")},
		Changes: "project.list worktree.list"},
	{Name: "settings.set", User: true, Args: Args{"key": "ember.enabled", "value": true}, Before: steps{claude("text-table.jsonl", "text-table.jsonl", "image.jsonl")},
		Changes: "ember.status settings.get"},
	{Name: "thread.send", User: true, Args: Args{"thread": "$thread", "text": "Remind me of tables"}, Before: steps{read("thread", "ember.status", "threadId")}, Until: []string{finished},
		Changes: "ember.request.messages thread.list thread.read", Later: "ember.status mcp.list thread.list thread.read"},
	{Name: "ember.request.add", User: true, Args: Args{"id": "$item", "title": "Tables"}, Before: steps{read("item", "ember.request.messages", "items.itemId")}, Makes: ids{"request": "id"},
		Changes: "ember.request.list ember.request.messages"},
	{Name: "ember.task.add", User: true, Args: Args{"title": "Try", "request": "$request"}, Makes: ids{"task": "id"},
		Changes: "ember.request.list ember.status ember.task.list"},
	{Name: "ember.task.edit", User: true, Args: Args{"id": "$task", "detail": "Again"},
		Changes: "ember.request.list ember.task.list"},
	{Name: "thread.send", User: true, Args: Args{"thread": "$thread", "text": "Go on"}, Until: []string{finished},
		Changes: "ember.request.messages thread.list thread.read", Later: "mcp.list thread.list thread.read"},
	{Name: "ember.request.link", User: true, Args: Args{"id": "$request", "item": "$item", "decision": true}, Before: steps{read("item", "ember.request.messages", "items.itemId")},
		Changes: "ember.request.list ember.request.messages"},
	{Name: "ember.task.done", User: true, Args: Args{"id": "$task", "outcome": "Done"},
		Changes: "ember.request.list ember.status ember.task.list ember.task.versions"},
	{Name: "ember.task.add", User: true, Args: Args{"title": "Another"}, Makes: ids{"task": "id"},
		Changes: "ember.status ember.task.list"},
	{Name: "ember.task.edit", User: true, Args: Args{"id": "$task", "state": "cancelled", "outcome": "Not needed"},
		Changes: "ember.status ember.task.list"},
	// Ember is told of it a second after the task's thread ends, and has a turn of its own then.
	{Name: "ember.task.start", User: true, Args: Args{"title": "Work", "project": "$project", "prompt": "Hello", "new-worktree": false}, Before: steps{read("ember", "ember.status", "threadId")},
		Makes: ids{"task": "task.id", "thread": "threadId"}, Until: []string{finished, heard},
		Changes: "ember.status ember.task.list thread.list thread.subscriptions", Later: "ember.status ember.task.list thread.list thread.read"},
	{Name: "ember.task.done", User: true, Args: Args{"id": "$task", "outcome": "Done"},
		Changes: "ember.status ember.task.list ember.task.versions"},
	{Name: "ember.task.edit", User: true, Args: Args{"receipt": "$receipt"}, Before: steps{receipt},
		Changes: "ember.status ember.task.list"},
	{Name: "ember.followup.propose", User: true, Args: Args{"item": "$item", "changes": `[{"action":"create","requestId":"$request","title":"Look","instruction":"Look again","at":"2099-01-01T00:00:00Z"}]`}, Makes: ids{"proposal": "id"},
		Changes: "ember.followup.list"},
	{Name: "ember.followup.answer", User: true, Args: Args{"id": "$proposal", "decision": "allow"},
		Changes: "ember.followup.list"},
	{Name: "ember.followup.act", User: true, Args: Args{"id": "$followup", "revision": 1, "action": "cancel"}, Before: steps{read("followup", "ember.followup.list", "followUps.id")},
		Changes: "ember.followup.list"},
	{Name: "ember.memory.add", User: true, Args: Args{"text": "Likes tables", "kind": "working"}, Makes: ids{"fact": "id"},
		Changes: "ember.memory.list"},
	{Name: "ember.memory.edit", User: true, Args: Args{"id": "$fact", "text": "Likes lists", "kind": "working"},
		Changes: "ember.memory.list"},
	{Name: "ember.memory.remove", User: true, Args: Args{"id": "$fact"},
		Changes: "ember.memory.list undo.list"},
	{Name: "ember.memory.add", User: true, Args: Args{"text": "Likes lists", "kind": "personal"},
		Changes: "ember.memory.list"},
	{Name: "ember.reset.apply", User: true, Args: Args{"token": "$token", "confirmation": "RESET"}, Before: steps{with("ember.reset.prepare", nil, ids{"token": "token"})},
		Changes: "ember.followup.list ember.memory.list ember.request.list ember.request.messages ember.status ember.task.list ember.task.versions thread.read"},
	{Name: "settings.set", User: true, Args: Args{"key": "ember.enabled", "value": false},
		Changes: "ember.status settings.get"},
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
	{Name: "project.add", Args: Args{"path": "$web"}, Makes: ids{"project": "id"}, Before: steps{web, folder("worktree", "web"), pr("1", "feature"), wait(`pr.list {"repo":"o/web","branch":"$branch"} has "number":1`)},
		Until:   []string{`project.list {"project":"$project"} has "month"`},
		Changes: "pr.get pr.list project.list worktree.list", Later: "pr.list project.list"},
	{Name: "pr.comment", Args: Args{"repo": "o/web", "number": 1, "body": "Hello"},
		Changes: "pr.get pr.list"},
	{Name: "pr.checkbox", Args: Args{"repo": "o/web", "number": 1, "index": 1, "text": "Two", "checked": true},
		Changes: "pr.get pr.list"},
	{Name: "pr.request-review", Args: Args{"repo": "o/web", "number": 1, "login": "kim"},
		Changes: "pr.get pr.list pr.reviewers"},
	{Name: "pr.request-review", Args: Args{"repo": "o/web", "number": 1, "login": "kim", "requested": false},
		Changes: "pr.get pr.list pr.reviewers"},
	{Name: "pr.draft", Args: Args{"repo": "o/web", "number": 1},
		Changes: "pr.get pr.list"},
	{Name: "pr.draft", Args: Args{"repo": "o/web", "number": 1, "draft": false},
		Changes: "pr.get pr.list"},
	{Name: "pr.auto-merge", Args: Args{"repo": "o/web", "number": 1, "method": "merge", "head": head1},
		Changes: "pr.get pr.list"},
	{Name: "pr.auto-merge", Args: Args{"repo": "o/web", "number": 1, "on": false},
		Changes: "pr.get pr.list"},
	{Name: "pr.close", Args: Args{"repo": "o/web", "number": 1},
		Changes: "pr.get pr.list"},
	{Name: "pr.close", Args: Args{"repo": "o/web", "number": 1, "closed": false},
		Changes: "pr.get pr.list"},
	{Name: "pr.merge", Args: Args{"repo": "o/web", "number": 1, "method": "merge", "head": head1, "deleteBranch": true},
		Changes: "pr.get pr.list project.list"},
	{Name: "pr.revert", Args: Args{"repo": "o/web", "number": 1},
		Changes: "pr.list"},
	{Name: "notification.act", User: true, Args: Args{"notification": "$notification", "action": 2}, Before: steps{claude("text-table.jsonl"), read("notification", "notification.list", "items.id")}, Makes: ids{"thread": "contents.threadId"}, Until: []string{finished, noCards},
		Changes: "diff.get git.branch.list notification.list thread.list worktree.list", Later: "notification.list thread.list"},
	{Name: "pr.review", Args: Args{"repo": "o/web", "number": 2, "verdict": "approve", "head": "0000000000000000000000000000000000000002"}, Before: steps{pr("2", "theirs")},
		Changes: "pr.get pr.list pr.reviewers"},
	{Name: "pr.create", Args: Args{"worktree": "$worktree", "title": "Side"}, Before: steps{git("web", "switch", "-qc", "side"), git("web", "commit", "-q", "--allow-empty", "-m", "side"), look, pr("2", "side")},
		Changes: "diff.get git.branch.list pr.list worktree.list"},
	{Name: "thread.new", Args: Args{"project": "$project", "prompt": "Hello", "name": "Reviews"}, Before: steps{claude("text-table.jsonl", "text-table.jsonl")}, Makes: ids{"thread": "thread.id"}, Until: []string{finished, linked},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "thread.pr.link", Args: Args{"thread": "$thread", "repo": "o/web", "number": 2},
		Changes: "pr.get thread.list"},
	// linked=false is the CLI's.
	{Name: "thread.pr.link", User: true, Args: Args{"thread": "$thread", "repo": "o/web", "number": 2, "linked": false},
		Changes: "pr.get thread.list"},
	{Name: "thread.pr.link", Args: Args{"thread": "$thread", "repo": "o/web", "number": 2},
		Changes: "pr.get thread.list"},
	// A page links the thread that the user picked in it at once. One that has the pull request
	// already, which changes nothing, is TestAPageLinksThePickedThread's.
	{Name: "thread.pr.link", Args: Args{"thread": "$thread", "repo": "o/web", "number": 2},
		Before:  steps{with("thread.pr.link", Args{"thread": "$thread", "repo": "o/web", "number": 2, "linked": false}, nil)},
		Changes: "pr.get thread.list", Shows: []string{`thread.list {"thread":["$thread"]} has o/web/pull/2`}},
	// A page's pr.task opens the app's dialog (ask), whose run is the window's: the user's here.
	{Name: "pr.task", User: true, Args: Args{"repo": "o/web", "number": 2, "kind": "changes", "thread": "$thread"}, Until: []string{finished},
		Changes: "thread.list thread.read", Later: "mcp.list thread.list thread.read"},
	{Name: "pr.task", User: true, Args: Args{"repo": "o/web", "number": 2, "kind": "ask", "text": "Why?"}, Makes: ids{"thread": "threadId"}, Until: []string{finished, linked},
		Changes: "thread.list", Later: "pr.get thread.list"},
	{Name: "pr.task", User: true, Args: Args{"repo": "o/web", "number": 2, "kind": "explain"}, Makes: ids{"thread": "threadId"}, Until: []string{finished, linked},
		Changes: "thread.list", Later: "pr.get thread.list"},
	{Name: "pr.task", User: true, Args: Args{"repo": "o/web", "number": 90, "kind": "findings"}, Makes: ids{"thread": "threadId"}, Until: []string{finished, linked},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "thread.snooze", Args: Args{"thread": []string{"$thread"}, "snoozed": false}, Before: steps{
		with("thread.snooze", Args{"thread": "$thread", "repo": "o/web", "number": 90, "until": "closed"}, nil), with("pr.close", Args{"repo": "o/web", "number": 90}, nil), wait(`thread.list {"thread":["$thread"]} has snooze ended`),
	},
		Changes: "thread.list"},
}
