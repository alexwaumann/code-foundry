package pageop

import (
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The navigations to a thread and to a terminal, which the app's commands do: they know how a
// snoozed thread opens, and that a quick terminal is under its thread. A page may name any that
// it can read.

func init() {
	provide(func(Deps) plugin.Provider {
		return plugin.ToOwnTab(pageapi.ThreadOpen, func(a *pageapi.ThreadIDArgs) error { return needID(&a.ID) })
	})
	provide(func(Deps) plugin.Provider {
		return plugin.ToOwnTab(pageapi.TerminalOpen, func(a *pageapi.TerminalTarget) error { return wantID(a.ID, "a terminal's") })
	})
}
