package pageop_test

import (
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
	// plugin.act clicks in a plugin's view without a window, for the same author.
	actsInViews = "it clicks in a plugin's views without a window, for its author at the command line"
	// plugin.new runs go (go mod init, go get) outside any sandbox, and links a copy as a dev
	// plugin: docs/PLUGIN-ACTIONS.md does not say who is asked when a page does that.
	startsPlugins = "it runs go and links a new plugin for its author, which no rule for pages settles yet"
)

// notForViews are the public actions that no page can call, each with its reason.
var notForViews = map[string]string{
	"daemon.start":          hasDaemon,
	"plugin.check":          checksViews,
	"page.trust":            usersAlone,
	"plugin.secrets.delete": usersAlone,
	"request.answer":        usersAlone,
	"plugin.act":            actsInViews,
	"plugin.new":            startsPlugins,
}
