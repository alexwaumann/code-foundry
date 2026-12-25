package pageop_test

import (
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Everybody can call every public action (docs/PLUGIN-ACTIONS.md, rule 8), so a plugin's view
// can do what the app's own views do, and be one of them. This test keeps that so: every public
// command that changes something is an operation of pluginsdk/pageapi, or stands in notForViews
// with the reason it is not. What decides trust or guards a secret is the user's alone, and
// refused to any page by the command itself.
func TestEveryActionIsAView(t *testing.T) {
	reg := command.NewRegistry()
	if err := all.Register(reg, all.Deps{Emitter: noWindows{}}); err != nil {
		t.Fatal(err)
	}
	public := map[string]bool{}
	for _, c := range reg.Declared() {
		if c.Internal != command.Public || c.ReadOnly {
			continue
		}
		public[c.Name] = true
		_, isOp := pageapi.Lookup(c.Name)
		why, listed := notForViews[c.Name]
		switch {
		case isOp && listed:
			t.Errorf("%s is a page operation now: take it out of notForViews (%s)", c.Name, why)
		case !isOp && !listed:
			t.Errorf("%s is a public action that no plugin's view can call. Give its command a Page (command.PageAction) "+
				"and run make gen, or declare it in pluginsdk/pageapi when a view's arguments differ for a reason; "+
				"else add it to notForViews in this file with the reason", c.Name)
		}
	}
	for name, why := range notForViews {
		if why == "" {
			t.Errorf("notForViews: %s has no reason", name)
		}
		if !public[name] {
			t.Errorf("notForViews: %s is no public command that changes something: take it out", name)
		}
	}
}

// Why a public action is no page operation.
const (
	// The daemon is what a page talks to, so a page has one already.
	hasDaemon = "it starts the daemon that a page talks through"
	// plugin.check draws a plugin's views and runs them, for the plugin's author at the command
	// line, which waits for it. A view is one of them.
	checksViews = "it draws and runs a plugin's views without a window, for its author at the command line"
	// Rule 8: what decides trust or guards a secret is the user's alone. The command refuses
	// every caller but the window's own controls and a terminal that no thread runs.
	usersAlone = "the user's alone (rule 8): the command refuses any page"
	// What the next pull request of this work brings.
	withRest = "comes with the rest of the actions"
)

// notForViews are the public actions that no page can call, each with its reason. Those with
// "comes with" are a list of what is still to do, and go as it is done.
var notForViews = map[string]string{
	"daemon.start":          hasDaemon,
	"plugin.check":          checksViews,
	"page.trust":            usersAlone,
	"plugin.secrets.delete": usersAlone,
	"request.answer":        usersAlone,
}

func init() {
	for _, n := range strings.Fields(`app.open app.restart app.update artifact.attach daemon.stop
		dictation.model.download dictation.model.remove dictation.vocabulary.add dictation.vocabulary.remove
		ember.open mcp.open mcp.reconnect memory.add memory.remove
		notification.dismiss notification.post notification.snooze notification.withdraw page.export page.open
		plugin.act plugin.enable plugin.install plugin.new plugin.restart plugin.uninstall plugin.update
		search.promote search.remove search.start search.stop settings.open settings.reset settings.set
		skill.enable skill.install skill.setup skill.uninstall skill.update terminal.quick terminal.remove
		terminal.send theme.delete theme.open theme.restore theme.save theme.set`) {
		notForViews[n] = withRest
	}
}
