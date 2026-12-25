package pageop

import (
	"context"
	"fmt"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.LayoutGet, layoutGet{d}) })
}

// layoutGet is the layout as its command gives it, which reads the layout store and finds a
// space by its name or the end of its id as the CLI does.
type layoutGet struct{ Deps }

func (layoutGet) Normalize(a *pageapi.LayoutGetArgs) error {
	a.Space, a.Thread = strings.TrimSpace(a.Space), strings.TrimSpace(a.Thread)
	return nil
}

func (p layoutGet) Read(ctx context.Context, a pageapi.LayoutGetArgs) (pageapi.Layout, error) {
	args := map[string]string{}
	if a.Space != "" {
		args["space"] = a.Space
	}
	if a.Thread != "" {
		args["thread"] = a.Thread
	}
	// As a page that names no file: what a caller that is not the user may read of it.
	res, err := p.Commands.Invoke(ctx, command.Context{Origin: command.OriginPage}, "layout.get", args)
	if err != nil {
		return pageapi.Layout{}, &pageapi.Error{Code: plugin.CommandErrorCode(err), Err: err}
	}
	out, ok := res.JSON.(pageapi.Layout)
	if !ok {
		return pageapi.Layout{}, fmt.Errorf("layout.get gave %T", res.JSON)
	}
	return out, nil
}

// Changes are the layout's commits. A window that only changes its size commits nothing: the
// width and height are those of the last commit's read.
func (p layoutGet) Changes(pageapi.LayoutGetArgs) []plugin.Change {
	return []plugin.Change{calm(plugin.On[layout.Event](p.Bus, nil))}
}
