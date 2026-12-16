package pageop

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.EditorList, editorList{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.EditorIcon, editorIcon{d}) })
}

// editorList is the editors that "Open in" offers.
type editorList struct{ Deps }

func (editorList) Normalize(*pageapi.EditorListArgs) error { return nil }

func (p editorList) Read(ctx context.Context, a pageapi.EditorListArgs) (pageapi.EditorListResult, error) {
	out := pageapi.EditorListResult{Editors: []pageapi.EditorApp{}}
	for _, e := range p.Desktop.EditorApps(ctx, a.Refresh) {
		out.Editors = append(out.Editors, pageapi.EditorApp{Name: e.Name, BundleID: e.BundleID, Path: e.Path})
	}
	return out, nil
}

// editorIcon is the icon of one.
type editorIcon struct{ Deps }

func (editorIcon) Normalize(a *pageapi.EditorIconArgs) error {
	return wantID(a.BundleID, "an app's bundle")
}

func (p editorIcon) Read(ctx context.Context, a pageapi.EditorIconArgs) (pageapi.AppIcon, error) {
	png, ok := p.Desktop.AppIcons(ctx, []string{a.BundleID})[a.BundleID]
	if !ok {
		return pageapi.AppIcon{}, pageapi.Errorf(pageapi.NotFound, "no icon for %q: it is not an editor that the app found, or its icon cannot be read", a.BundleID)
	}
	return pageapi.AppIcon{MIME: "image/png", Contents: png}, nil
}
