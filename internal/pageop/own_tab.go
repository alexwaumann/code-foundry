package pageop

import (
	"errors"
	"path/filepath"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The navigations to a thread, a new thread's composer and a terminal, and a new terminal, which
// the app's commands do: they know how a snoozed thread opens, where an empty composer is, that a
// quick terminal is under its thread, and who a shell belongs to. A page may name any that it can
// read.

func init() {
	provide(func(Deps) plugin.Provider {
		return plugin.ToOwnTab(pageapi.ThreadOpen, func(a *pageapi.ThreadOpenArgs) error { return needThread(&a.Thread) })
	})
	// The command reads each attachment as the page may read it (file.read's refusals).
	provide(func(Deps) plugin.Provider { return plugin.ToOwnTab(pageapi.ComposerOpen, nil) })
	provide(func(Deps) plugin.Provider {
		return plugin.ToOwnTab(pageapi.TerminalOpen, func(a *pageapi.TerminalOpenArgs) error { return wantID(a.Terminal, "a terminal's") })
	})
	// No plugin's page gives the line for its shell (run): one without a program of its own would
	// run any by that, which nobody was asked about when they installed it. An HTML page's own
	// question says that it can run programs.
	provide(func(Deps) plugin.Provider {
		return plugin.InNewTab(pageapi.TerminalNew, func(a *pageapi.TerminalNewArgs) error {
			if a.Key != "" {
				// A plugin's page has its shell by key from the plugin store (companion.go).
				return errors.New("key names a plugin page's own shell: only a plugin's page opens one by it")
			}
			if a.Cwd != "" && !filepath.IsAbs(a.Cwd) {
				return errors.New("cwd is an absolute path")
			}
			return nil
		}, "run")
	})
}
