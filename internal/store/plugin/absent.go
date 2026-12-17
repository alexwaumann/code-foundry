package plugin

import (
	"cmp"
	"fmt"
	"strings"
)

// A plugin's commands are in the registry only while it may run (apply registers them, and
// takes them out of it when the plugin is disabled, made for another Code Foundry or does not
// load). Whoever runs one of them then, from the bell, the CLI, a page, or a palette or
// keybinding that has not caught up yet, is told by the registry what the plugin needs
// (command.Absences), not that there is no such command.

// settingsPlugins is where the user enables and updates a plugin.
const settingsPlugins = "Settings → Plugins"

// WhyAbsent implements command.Absences: for a command plugin.<name>.<...> of a plugin that is
// installed and whose commands are not registered, why, with what to do about it. "" for
// any other name, and for a plugin whose commands are registered (a name it does not declare
// is just unknown).
func (m *Manager) WhyAbsent(name string) string {
	plugin, rest, ok := strings.Cut(strings.TrimPrefix(name, "plugin."), ".")
	if !ok || rest == "" || !strings.HasPrefix(name, "plugin.") {
		return ""
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	e := m.entries[plugin]
	if e == nil {
		return ""
	}
	return m.absentLocked(e)
}

// absentLocked is why e's commands are not registered, "" when they are. m.mu held.
func (m *Manager) absentLocked(e *entry) string {
	shown := cmp.Or(e.manifest.DisplayNameOr(), e.name)
	versioned := shown
	if v := e.manifest.Version; v != "" {
		versioned += " " + v
	}
	switch {
	case e.needs != "" && e.dev:
		// Its author changes it: the error says what to change.
		return e.loadErr
	case e.needs == NeedsPluginUpdate:
		return fmt.Sprintf("%s needs an update to run here: update it in %s", versioned, settingsPlugins)
	case e.needs == NeedsAppUpdate:
		return fmt.Sprintf("%s needs a newer Code Foundry to run: update Code Foundry", versioned)
	case e.loadErr != "":
		return fmt.Sprintf("%s cannot load (%s)", shown, e.loadErr)
	case !e.row.Enabled:
		return fmt.Sprintf("%s is disabled: enable it in %s", shown, settingsPlugins)
	case e.regErr != "":
		return fmt.Sprintf("%s: %s", shown, e.regErr)
	}
	return ""
}
