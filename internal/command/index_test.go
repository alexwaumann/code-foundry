package command_test

import (
	"slices"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// noIndex is every command the agents' command index leaves out by mark (Command.NoIndex):
// a control of the GUI, or the user's own, that a model has no use for or has a better verb
// for. Adding a verb here is a decision: the default is to be listed.
//
//   - The thread info card and its menus: thread.shell.stop, file.apps.
//   - GUI pickers, where agents call the verb behind them:
//     pr.goto (the palette's Go to Pull Request; agents read pull requests with pr.* and gh;
//     listing it put the guide over its budget).
//   - The user's own moves around the window: full screen (pane.fullscreen: window state),
//     focusing a pane (pane.focus: a model never takes the focus unasked) and reordering the
//     top bar (space.move).
//   - The shell window's terminal key (terminal.quick): the user's view; a
//     model starts shells with terminal.new.
//   - The shell's composer and its drafts (composer.open, composer.draft.*): a model starts
//     threads with thread.new.
//   - The bell (notification.*): the user's. Posting is a verb any caller has (`commands`,
//     `help notification post`), with no text steering agents to it.
//   - notification.post --thread: a waiting thread is told of it by the line thread.subscribe prints when it
//     adds a subscription, the moment it matters; listing it put the guide over its budget.
//   - The trust in a page (page.trust) and page.get, which shows it: the user's
//     decision; listing them put the guide over its budget.
//   - Answering what a thread asked for (request.answer): only the user does. A thread is
//     woken with the answer, so it has no use for the list (request.list).
//   - Only Ember and the user may use Ember’s private memory, request and review commands. Ember learns
//     them from its own rules.
//   - A plugin's question and pick (dialog.show, picker.show): a thread asks the user in its conversation.
var noIndex = []string{
	"composer.open", "dialog.show",
	"ember.followup.act", "ember.followup.answer", "ember.followup.list", "ember.followup.propose",
	"ember.memory.add", "ember.memory.edit", "ember.memory.list", "ember.memory.remove", "ember.recall",
	"ember.request.add", "ember.request.get", "ember.request.link", "ember.request.list", "ember.request.messages",
	"ember.task.versions",
	"file.apps", "file.discard", "file.edit", "file.write",
	"notification.dismiss", "notification.list", "notification.post",
	"notification.snooze", "notification.withdraw", "page.get", "page.trust",
	"pane.focus", "pane.fullscreen", "picker.show", "plugin.secrets.delete", "plugin.secrets.list", "pr.goto", "request.answer", "request.list", "space.move", "tab.rename", "tab.reopen",
	"terminal.quick", "thread.message.cancel",
	"thread.shell.stop", "thread.unread"}

func TestNoIndexCommandsAreTheList(t *testing.T) {
	f := newFixture(t)
	var got []string
	// The user's own terminal, which lists what is the user's and Ember's too.
	for _, l := range f.reg.List(command.Context{Origin: command.OriginCLI}, true) {
		if l.NoIndex {
			got = append(got, l.Name)
		}
	}
	slices.Sort(got)
	if !slices.Equal(got, noIndex) {
		t.Fatalf("NoIndex commands:\n got %q\nwant %q", got, noIndex)
	}
}
