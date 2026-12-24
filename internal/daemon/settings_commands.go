package daemon

import (
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
)

// setSettingsCommands tells the settings store which commands reg holds now: their
// keybinding fields, and which keybinding overrides name a command. The registry has the
// overrides from the last change by the time a plugin's commands come or go.
func setSettingsCommands(st *settings.Store, reg *command.Registry) {
	st.SetCommands(settings.CommandInfos(reg.Declared()))
}

// settingsCommandHost is the command registry as the plugin store sees it: whenever a
// plugin's commands come or go (enable, disable, a manifest change), the settings store
// learns the new command list, so a keybinding override of a plugin command applies once
// the plugin registers it (it is kept in the file, reported as an issue, while the
// plugin is off).
type settingsCommandHost struct {
	*command.Registry
	settings *settings.Store
}

var _ plugin.CommandHost = settingsCommandHost{}

// ReplacePrefix replaces the commands under prefix, then updates the settings store.
func (h settingsCommandHost) ReplacePrefix(prefix string, cmds []command.Command) error {
	if err := h.Registry.ReplacePrefix(prefix, cmds); err != nil {
		return err
	}
	setSettingsCommands(h.settings, h.Registry)
	return nil
}
