package pageop

import (
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.ByCommand(pageapi.FileWrite, d.fileWriteTarget, nil) })
}

// fileWriteTarget makes the path absolute for file.write's command, which refuses what it may not
// write: a page may write where it may not read, as the user may.
func (d Deps) fileWriteTarget(a *pageapi.FileWriteArgs) error {
	return d.fileTarget(&a.FileTarget)
}
