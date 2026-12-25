package pageop

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.FileApps, fileApps{d}) })
}

// finderPath is where Finder is.
const finderPath = "/System/Library/CoreServices/Finder.app"

// fileApps is the editors that "Open in" offers, and Finder, with their icons.
type fileApps struct{ Deps }

func (fileApps) Normalize(*pageapi.FileAppsArgs) error { return nil }

func (p fileApps) Read(ctx context.Context, a pageapi.FileAppsArgs) (pageapi.FileAppsResult, error) {
	out := pageapi.FileAppsResult{Items: []pageapi.EditorApp{}}
	for _, e := range p.Desktop.EditorApps(ctx, a.Refresh) {
		out.Items = append(out.Items, pageapi.EditorApp{Name: e.Name, BundleID: e.BundleID, Path: e.Path})
	}
	out.Items = append(out.Items, pageapi.EditorApp{Name: "Finder", BundleID: pageapi.Finder, Path: finderPath})
	ids := make([]string, len(out.Items))
	for i, e := range out.Items {
		ids[i] = e.BundleID
	}
	icons := p.Desktop.AppIcons(ctx, ids)
	for i, e := range out.Items {
		if png, ok := icons[e.BundleID]; ok && len(png) > 0 {
			out.Items[i].Icon = &pageapi.AppIcon{MIME: "image/png", Contents: png}
		}
	}
	return out, nil
}
