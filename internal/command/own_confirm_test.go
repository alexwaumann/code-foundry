package command_test

import (
	"slices"
	"testing"
)

// The commands that ask every caller, a trusted page and a plugin included: their own
// confirmation is the only question such a caller's user sees (TestWhoIsAsked). Taking a
// name off a list lets a page's click run it unasked, so it is a decision.

// asksAlways asks before every call.
var asksAlways = []string{
	"artifact.delete", "project.delete",
	"project.remove", "skill.uninstall", "workspace.remove", "worktree.cleanup", "worktree.delete",
}

// asksWhen asks when ConfirmIf says this call loses something (a file replaced, work that
// runs, a draft with text), or that it would be carried out (a merge of a commit it names, a
// call by the user of what everybody else is refused).
var asksWhen = []string{
	"app.restart", "artifact.save", "daemon.stop", "dictation.model.remove", "git.branch.delete", "memory.remove", "page.export", "plugin.act",
	"plugin.enable", "plugin.install", "plugin.secrets.delete",
	"plugin.uninstall", // not a built-in, which is refused without a question
	"pr.auto-merge", "pr.close", "pr.merge", "pr.revert", "search.remove", "settings.set", "skill.enable", "space.remove", "tab.close", "terminal.remove", "theme.delete", "thread.archive",
	"thread.remove", "thread.restart", "thread.unsubscribe",
	"undo.run",       // where a call that puts the change back would ask
	"workspace.edit", // taking a project out, where its undo is not shown
}

func TestCommandsThatAskEverybody(t *testing.T) {
	f := newFixture(t)
	var always, when []string
	for _, l := range f.reg.Declared() {
		switch c, _ := f.reg.Get(l.Name); {
		case c.Confirm == "":
		case c.ConfirmIf == nil:
			always = append(always, l.Name)
		default:
			when = append(when, l.Name)
		}
	}
	slices.Sort(always)
	slices.Sort(when)
	if !slices.Equal(always, asksAlways) {
		t.Errorf("commands that always ask = %q\nwant %q", always, asksAlways)
	}
	if !slices.Equal(when, asksWhen) {
		t.Errorf("commands that ask when ConfirmIf says = %q\nwant %q", when, asksWhen)
	}
}
