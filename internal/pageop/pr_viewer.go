package pageop

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.PRViewer, prViewer{d}) })
}

// prViewer is who is signed in to GitHub, or why nobody is.
type prViewer struct{ Deps }

func (prViewer) Normalize(*pageapi.None) error { return nil }

func (p prViewer) Read(ctx context.Context, _ pageapi.None) (pageapi.Viewer, error) {
	v, err := answer(p.Gh.GetViewer(ctx, connect.NewRequest(&v1.GetViewerRequest{})))
	if err != nil {
		return pageapi.Viewer{}, err
	}
	return viewerOf(v), nil
}

func (p prViewer) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{p.anotherViewer()}
}
