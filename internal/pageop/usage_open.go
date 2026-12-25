package pageop

import (
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The Usage page's tab, which the app's command opens as the user's own button does.
func init() {
	provide(func(Deps) plugin.Provider { return plugin.ToOwnTab(pageapi.UsageOpen, nil) })
}
