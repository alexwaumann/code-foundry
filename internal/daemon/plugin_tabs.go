package daemon

import (
	"context"

	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// pluginTabs is plugin.TabOpener over the layout store: a plugin surface's show command opens
// its tab by the placement rules, as the view.open verbs do. A call that does not take the user's
// focus keeps it where it is.
type pluginTabs struct {
	layout layoutstore.Store
	// opened is told of a file that the user opens from a page in a thread's tab.
	opened func(ctx context.Context, threadID, path string)
}

func (p pluginTabs) OpenTab(ctx context.Context, tb *core.Tab, at plugin.Placement) (core.Result, uint64, error) {
	c, err := p.layout.Apply(ctx, &core.OpenSurface{Pane: at.Pane, Index: at.Index, Edge: at.Edge, Frac: at.Size, Tab: tb, Focus: at.Focus, By: at.By, Merge: at.Merge, Own: at.Own}, layoutstore.ApplyOptions{KeepFocus: !at.Focus, Keyboard: at.Keyboard})
	if err == nil && tb.Kind == "file" && tb.Thread != "" && at.By == "" {
		p.opened(ctx, tb.Thread, tb.Params["path"])
	}
	return c.Result, c.Rev, err
}

// tab is the layout tab called id, nil for none (plugin.Options.TabOf). It is the layout's own:
// the caller only reads it.
func (p pluginTabs) tab(id string) *core.Tab {
	snap := p.layout.Snapshot()
	if snap == nil || snap.State == nil {
		return nil
	}
	_, _, t := snap.State.FindTab(id)
	return t
}
