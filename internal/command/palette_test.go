package command_test

import (
	"slices"
	"testing"
)

// noPalette is every command the GUI palette does not list (Command.NoPalette). Adding
// a verb here is a decision, by one of three tests:
//   - a query whose only output is a text toast (listings, thread.get, settings.get):
//     the GUI shows the same thing in a panel or page;
//   - a verb for the model or the CLI to drive the app (ui.notify, thread.respond,
//     thread.subscribe, view.open.file) or Ember's task board (ember.*);
//   - a verb whose required arg is an opaque id the palette can only take as typed text
//     (a plugin or skill name, a repo slug and PR number, an action id) while a page
//     offers the action on the right row.
//
// Kept listed on purpose: anything with a presenter, a chord, an enum pick list or no
// prompt at all, and a required id that defaults from the context (thread.fork,
// terminal.kill run in one Enter on the active one). thread.interrupt stays for the
// keyboard; thread.budget is an Ember and agent knob, so it is out.
var noPalette = []string{
	"action.edit", "action.last", "action.list", "action.remove", "action.run", "action.runs", "action.stop",
	"action.wait", "app.version", "artifact.attach", "artifact.delete", "artifact.edit", "artifact.list", "artifact.open", "artifact.save", "composer.stage", "daemon.capabilities", "daemon.status", "daemon.version", "data.list", "data.read", "data.watch",
	"dictation.hold", "dictation.start", "dictation.status", "dictation.stop", "dictation.vocabulary.edit",
	"ember.board", "ember.disable", "ember.enable", "ember.archive.list", "ember.archive.read", "ember.reset.apply", "ember.reset.prepare",
	"ember.followup.act", "ember.followup.decide", "ember.followup.list", "ember.followup.propose",
	"ember.memory.add", "ember.memory.edit", "ember.memory.forget", "ember.memory.list",
	"ember.recall", "ember.remember", "ember.request.add", "ember.request.link", "ember.request.list", "ember.request.messages", "ember.request.get", "ember.reseed",
	"ember.status", "ember.task.add", "ember.task.cancel", "ember.task.done", "ember.task.revise", "ember.task.versions", "ember.task.list",
	"ember.task.get", "ember.task.start", "ember.task.update", "file.export", "memory.add", "memory.remove",
	"memory.get", "notification.act", "notification.dismiss", "notification.list", "notification.post", "notification.seen", "notification.snooze",
	"notification.withdraw", "page.check", "page.export", "page.get", "page.open", "page.trust", "page.update.dismiss",
	"plugin.act", "plugin.browse", "plugin.dev", "plugin.disable", "plugin.enable",
	"plugin.environment", "plugin.install", "plugin.list", "plugin.logs", "plugin.menu", "plugin.copy", "plugin.new", "plugin.open", "plugin.restart",
	"plugin.secrets.delete", "plugin.secrets.list", "plugin.skills.disable", "plugin.skills.enable", "plugin.surface",
	"plugin.uninstall", "plugin.wakes", "pr.auto-merge", "pr.checkbox", "pr.close", "pr.close --closed=false", "pr.comment", "pr.draft", "pr.draft --draft=false",
	"pr.get", "pr.get --fresh", "pr.list", "pr.merge", "pr.open", "pr.request-review", "pr.revert", "pr.review", "pr.task",
	"pr.task --kind ask", "pr.task --kind explain", "pr.task --kind findings", "project.branch.delete", "project.list", "request.answer", "request.list", "settings.get", "settings.file",
	"search.agent", "search.find", "search.forget", "search.get", "search.open-hit", "search.promote", "search.recent", "search.report",
	"search.seen", "search.stop", "settings.reset", "settings.set", "skill.search", "skill.disable", "skill.enable",
	"skill.install", "skill.remove", "skill.setup", "skill.uninstall", "terminal.detach-companion", "terminal.list", "terminal.open",
	"theme.check", "theme.list", "theme.restore", "theme.save", "theme.get", "thread.agent.open", "thread.artifact.link",
	"thread.agents", "thread.ask", "thread.pass-up", "thread.budget", "thread.checkouts", "thread.commands",
	"thread.focus", "thread.get", "thread.info", "thread.label", "thread.list", "thread.look",
	"thread.mcp", "thread.mcp-reconnect", "thread.message.cancel", "thread.message.resend", "thread.move", "thread.pr.link", "thread.project.add", "thread.project.remove", "thread.prompts", "thread.search", "thread.read", "thread.report", "thread.reports",
	"thread.reseed", "thread.respond", "thread.send", "thread.setup.cancel", "thread.setup.discard", "thread.setup.retry", "thread.shell.stop", "thread.snooze.events", "thread.subscribe", "thread.subscriptions",
	"thread.unsubscribe", "thread.wait", "thread.workspace", "ui.focus.project",
	"ui.notify", "ui.palette.open", "ui.presence", "thread.usage",
	"view.visual", "view.open.diff", "view.open.file", "view.open.gallery", "url.open",
	"workspace.add-project", "workspace.list", "workspace.remove", "workspace.remove-project",
	"workspace.open.editor", "workspace.set-primary", "editor.list",
	"layout.get", "layout.threads-open-as.preview", "pane.focus", "pane.move", "pane.resize", "space.move", "tab.focus", "tab.move", "help.open shortcuts", "thread.open",
	"composer.draft.clear", "composer.draft.discard", "composer.draft.label", "composer.draft.open", "composer.draft.start", "composer.new",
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
