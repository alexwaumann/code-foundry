package command_test

import (
	"slices"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// readOnly is every command that only reads (Command.ReadOnly): a page's bridge runs these
// without a user gesture. Adding a verb here is a decision: it must create, change, send,
// run, open or write nothing and move no window. A refresh (project.refresh,
// app.update.check, skill.refresh) is not here: it makes the daemon do work. A new verb is
// a change until it is added.
//
// The marker is per verb, not per call, so a verb with a flag that does work is not
// read-only: thread.mcp (it can start a stopped Claude, asks Claude when nothing is
// cached, writes the database and publishes the change), skill.search (--refresh is
// skill.refresh) and plugin.browse (--refresh, or an index older than an hour, fetches
// the registries and writes the cache). A page lists them from a click. Kept on purpose:
//   - pr.get reads the gh store's cache and asks GitHub only after about 30 s or once
//     the poll saw the pull request move, through the store's one queue, which coalesces
//     the same request: a page polling a pull request costs what its PR panel does. A
//     page looping over many pull requests spends the shared GraphQL budget, and a rate
//     limit pauses the poller; the daemon cannot tell one page's calls from the CLI's
//     (they share a context), so there is no per-caller rate. Any page could already ask
//     for pr.get --fresh unasked, under its name before 1.0.0.
//   - pr.list reads the app's copy; --fresh polls at most once in 10 s however often it
//     is asked (api.freshPollFloor).
//   - thread.wait and action.wait can block for up to 24 h (action.wait without a
//     limit). Both end with the request's context, and an aborted Connect call ends that
//     (api.TestInvokeCancelReachesTheCommand): the GUI aborts a page's call when the page
//     cancels it, times out or goes. action.wait may record a lost terminal run as
//     finished, which is the end it already had, not one it causes.
var readOnly = []string{
	"action.last", "action.list", "action.runs", "action.wait",
	"app.version",
	"artifact.list",
	"daemon.capabilities", "daemon.status", "daemon.version",
	"data.list", "data.read", "data.watch",
	"dictation.status",
	"ember.board", "ember.archive.list", "ember.archive.read", "ember.reset.prepare",
	"ember.followup.list",
	"ember.memory.list", "ember.recall", "ember.request.list", "ember.request.messages", "ember.request.get", "ember.status", "ember.task.list", "ember.task.get", "ember.task.versions",
	"memory.get", "notification.list", "page.check", "page.get",
	"plugin.environment", "plugin.list", "plugin.logs", "plugin.menu", "plugin.secrets.list", "plugin.wakes",
	"pr.get", "pr.list",
	"project.list",
	"request.list",
	"settings.get", "settings.file",
	"terminal.list",
	"theme.check", "theme.list", "theme.get",
	"thread.agents", "thread.checkouts", "thread.commands", "thread.get", "thread.list", "thread.prompts", "thread.search", "thread.snooze.events", "thread.read", "search.recent", "search.get",
	"thread.reports", "thread.subscriptions", "thread.wait",
	"ui.presence",
	"thread.usage",
	"workspace.list", "editor.list",
	"layout.get", "layout.threads-open-as.preview",
}

// Every registered command is classified on purpose: the read-only ones are exactly the
// list above, so marking a verb, or forgetting to unmark one, fails here.
func TestReadOnlyCommandsAreTheList(t *testing.T) {
	f := newFixture(t)
	var got []string
	for _, l := range f.reg.Declared() {
		if l.ReadOnly {
			got = append(got, l.Name)
		}
	}
	slices.Sort(got)
	want := slices.Sorted(slices.Values(readOnly))
	for _, n := range want {
		if _, ok := f.reg.Get(n); !ok {
			t.Errorf("%s is listed read-only but not registered", n)
		}
	}
	if !slices.Equal(got, want) {
		t.Errorf("read-only commands:\n got  %v\n want %v", got, want)
	}
}

func TestReadOnlyMarker(t *testing.T) {
	f := newFixture(t)
	tests := []struct {
		name string
		want bool
	}{
		{"thread.get", true},
		{"thread.wait", true},
		{"action.wait", true},
		{"pr.get", true},
		{"pr.list", true},
		{"settings.get", true},
		{"daemon.capabilities", true},
		{"ui.presence", true},
		{"ember.board", true},
		// Sends, runs, creates, changes.
		{"thread.send", false},
		{"thread.new", false},
		{"thread.respond", false},
		{"action.run", false},
		{"terminal.new", false},
		{"settings.set", false},
		{"memory.add", false},
		{"theme.save", false},
		{"pr.merge", false},
		{"ember.task.add", false},
		// Refreshes make the daemon work, and so do verbs with a refreshing flag.
		{"thread.mcp", false},
		{"skill.search", false},
		{"plugin.browse", false},
		{"project.refresh", false},
		{"app.update.check", false},
		// They move the user's screen.
		{"artifact.attach", false}, {"artifact.open", false}, {"page.open", false}, {"view.visual", false},
		{"view.open.file", false},
		{"view.open.diff", false},
		{"view.projects", false},
		{"thread.focus", false},
		{"ui.notify", false},
		{"ui.palette.open", false},
		{"worktree.reveal", false},
		{"url.open", false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			c, ok := f.reg.Get(tc.name)
			if !ok {
				t.Fatalf("%s not registered", tc.name)
			}
			if c.ReadOnly != tc.want {
				t.Errorf("ReadOnly = %v, want %v", c.ReadOnly, tc.want)
			}
		})
	}
}

// A page's bridge invokes with the context the CLI inside the page's thread sends: the
// thread and no view (UiContext.active_view's comment). What that thread's agent can run,
// its page can: verbs that take a thread or work from the CLI are available there.
func TestPageContextIsTheThreadsCLI(t *testing.T) {
	f := newFixture(t)
	page := command.Context{ActiveThreadID: "s1"}
	tests := []struct {
		name string
		want bool
	}{
		{"thread.get", true},
		{"thread.send", true},
		{"thread.archive", true},
		{"artifact.attach", true}, {"view.visual", true},
		{"view.open.file", true},
		{"view.open.gallery", true},
		{"terminal.new", true},
		{"action.run", true},
		{"thread.new", true},
		{"thread.agent.up", true},
		// As for the CLI, a verb on a worktree or terminal needs one named in its args
		// (Invoke overlays a context-bound arg before When), not the thread alone.
		{"git.push", false},
		{"terminal.kill", false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			c, ok := f.reg.Get(tc.name)
			if !ok {
				t.Fatalf("%s not registered", tc.name)
			}
			if got := c.Available(page); got != tc.want {
				t.Errorf("available in a page of thread s1 = %v, want %v", got, tc.want)
			}
		})
	}
}
