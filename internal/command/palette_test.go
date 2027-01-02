package command_test

import (
	"slices"
	"testing"
)

// noPalette is every command the GUI palette does not list (Command.NoPalette). Adding
// a verb here is a decision, by one of three tests:
//   - a query whose only output is a text toast (listings, thread.list, settings.get):
//     the GUI shows the same thing in a panel or page;
//   - a verb for the model or the CLI to drive the app (notification.post --toast, thread.respond,
//     thread.subscribe, file.open) or Ember's task board (ember.*);
//   - a verb whose required arg is an opaque id the palette can only take as typed text
//     (a plugin or skill name, a repo slug and PR number, an action id) while a page
//     offers the action on the right row.
//
// Kept listed on purpose: anything with a presenter, a chord, an enum pick list or no
// prompt at all, and a required id that defaults from the context (thread.fork,
// terminal.remove run in one Enter on the active one). thread.interrupt stays for the
// keyboard.
var noPalette = []string{
	"action.edit", "action.list", "action.output", "action.remove", "action.run", "action.runs", "action.stop",
	"app.open", "app.status", "daemon.start", "dictation.hold-key", "dictation.learn", "dictation.unlearn", "dictation.vocabulary.list", "palette.open",
	"artifact.attach", "artifact.delete", "artifact.edit", "artifact.list", "artifact.open", "artifact.save", "command.list", "composer.stage",
	"dictation.status",
	"ember.reset.apply", "ember.reset.prepare",
	"ember.followup.act", "ember.followup.answer", "ember.followup.list", "ember.followup.propose",
	"ember.memory.add", "ember.memory.edit", "ember.memory.remove", "ember.memory.list",
	"ember.recall", "ember.request.add", "ember.request.link", "ember.request.list", "ember.request.messages", "ember.request.get", "ember.status", "ember.task.add", "ember.task.edit", "ember.open", "ember.task.done", "ember.task.versions", "ember.task.list",
	"ember.task.start", "file.discard", "file.edit", "file.unsaved", "memory.add", "memory.remove",
	"memory.list", "notification.act", "notification.dismiss", "notification.list", "notification.post", "notification.seen", "notification.snooze", "notification.toast.answer",
	"notification.withdraw", "page.check", "page.export", "page.get", "page.open", "page.trust", "page.update.dismiss",
	"mcp.list", "mcp.reconnect", "plugin.act", "plugin.check", "plugin.enable", "plugin.enable --enabled=false",
	"plugin.install", "plugin.install --enable", "plugin.list", "plugin.logs", "plugin.new", "plugin.open", "plugin.restart",
	"plugin.search", "plugin.secrets.delete", "plugin.secrets.list",
	"plugin.uninstall", "pr.auto-merge", "pr.checkbox", "pr.close", "pr.close --closed=false", "pr.draft", "pr.draft --draft=false",
	"pr.branches", "pr.get", "pr.get --fresh", "pr.list", "pr.open", "pr.revert", "pr.task",
	"pr.task --kind ask", "pr.task --kind explain", "pr.task --kind findings", "git.branch.delete", "git.branch.restore", "project.edit", "project.list", "request.answer", "request.list", "settings.get",
	"search.promote", "search.list", "search.record", "search.remove", "search.start", "search.report",
	"search.seen", "search.stop", "settings.reset", "settings.set", "skill.list", "skill.search", "skill.enable", "skill.enable --enabled=false",
	"skill.install", "skill.setup", "skill.uninstall", "terminal.detach-companion", "terminal.list", "terminal.open",
	"theme.list", "theme.report", "theme.restore", "theme.save", "thread.artifact.link",
	"thread.agents", "thread.ask", "thread.pass-up",
	"thread.list",
	"thread.message.cancel", "thread.message.resend", "thread.project.add", "thread.project.remove", "thread.search", "thread.read", "thread.report",
	"thread.respond", "thread.send", "thread.setup.discard", "thread.shell.stop", "thread.snooze-options", "thread.subscribe", "thread.subscriptions",
	"thread.unsubscribe", "thread.wait", "thread.edit", "thread.visual.add",
	"undo.list", "undo.run", // the palette's Undo… picks from undo.list
	"usage.get",
	"diff.open", "file.open", "url.open", "view.find",
	"workspace.edit", "workspace.edit active", "workspace.list", "worktree.list",
	"file.apps",
	"layout.get", "layout.window", "pane.focus", "pane.move", "pane.resize", "space.move", "tab.focus", "tab.move", "help.open shortcuts", "thread.open",
	"composer.draft.clear", "composer.draft.discard", "composer.draft.label", "composer.draft.open", "composer.draft.start", "composer.take", "composer.open",
	"backdrop.import", "backdrop.remove",
	// The window's answers to the save dialog of file.write --save-as and the Add Project dialog
	// of a page's project.add.
	"file.picked", "dialog.answered",
	// A plugin's question and pick, which its backend or its page asks.
	"dialog.show", "picker.show",
	// The Show button in a File tab whose view may not read its file: of that tab alone.
	"file.show",
	// The reads that RegisterReads gives a command of their names, the window's own too.
	"backdrop.list", "backdrop.read", "ember.task.version", "ember.task.version.file", "file.directories", "file.ignored", "file.infer", "file.viewable",
	"project.inspect", "project.publish-owners", "repo.get", "repo.search", "thread.commands.builtin", "thread.placement", "thread.request", "worktree.cleanable", "worktree.detail",
	"diff.file", "diff.get", "file.match", "file.read", "file.search", "file.stat", "git.branch.list", "git.log", "pr.image", "pr.reviewers", "terminal.text",
}

// Every registered command is classified on purpose: the unlisted ones are exactly the
// list above, so marking a verb, or forgetting to unmark one, fails here.
func TestNoPaletteCommandsAreTheList(t *testing.T) {
	f := newFixture(t)
	var got []string
	for _, l := range f.reg.Declared() {
		for _, c := range l.Calls {
			if c.NoPalette {
				got = append(got, c.Call)
			}
		}
	}
	slices.Sort(got)
	want := slices.Clone(noPalette)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Fatalf("NoPalette commands:\n got %q\nwant %q", got, want)
	}
}
