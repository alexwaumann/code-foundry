package pageop

import (
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A question to the user, which dialog.show asks: its command decides who may ask.

func init() {
	provide(func(Deps) plugin.Provider { return plugin.ByCommand(pageapi.DialogShow, nil, nil) })
}
