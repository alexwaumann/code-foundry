package pageop

import (
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The actions on a thread. The command of the same name does each of them.

func init() {
	for _, p := range []plugin.Provider{
		plugin.ByCommand(pageapi.ThreadRename, nil, nil),
		plugin.ByCommand(pageapi.ThreadPin, nil, nil),
		// Without archived the command toggles.
		plugin.ByCommand(pageapi.ThreadArchive, nil, map[string]string{"archived": "true"}),
		// The command finds the tab's thread by itself.
		plugin.ByCommand(pageapi.ComposerStage, nil, nil),
	} {
		provide(func(Deps) plugin.Provider { return p })
	}
}
