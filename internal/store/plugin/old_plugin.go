package plugin

import (
	"fmt"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// OldPluginError is a plugin whose surfaces are not pages, which is all that this Code Foundry
// shows. One that is installed stays, with its data and its tabs, and is never started: the
// version that replaces it finds everything in place.
type OldPluginError struct{ Name, Version string }

func (e *OldPluginError) Error() string {
	return fmt.Sprintf("%s %s was made for an older Code Foundry and needs an update: its surfaces are not HTML pages (uiVersion %d in plugin.json)", e.Name, e.Version, pluginsdk.UIVersion)
}

// oldPlugin is the error for a manifest from before pages, else nil.
func oldPlugin(mf pluginsdk.Manifest) error {
	if len(mf.Surfaces) == 0 || mf.UIVersion >= pluginsdk.UIVersion {
		return nil
	}
	return &OldPluginError{Name: mf.DisplayNameOr(), Version: mf.Version}
}
