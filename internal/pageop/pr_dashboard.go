package pageop

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.PRDashboard, prDashboard{d}) })
}

// prDashboard is the user's pull requests everywhere, from the GitHub store's polls. The
// lists of the user's projects are polled only while somebody asks for them.
type prDashboard struct{ Deps }

func (prDashboard) Normalize(*pageapi.PRDashboardArgs) error { return nil }

func (p prDashboard) Read(ctx context.Context, a pageapi.PRDashboardArgs) (pageapi.Dashboard, error) {
	d, err := answer(p.Gh.GetDashboard(ctx, connect.NewRequest(&v1.GetDashboardRequest{WatchProjects: a.Projects})))
	if err != nil {
		return pageapi.Dashboard{}, err
	}
	return dashboardOf(d), nil
}

func (p prDashboard) Changes(a pageapi.PRDashboardArgs) []plugin.Change {
	out := []plugin.Change{
		p.anotherViewer(),
		plugin.On[gh.DashboardUpdated](p.Bus, nil),
		// A first poll that finds nothing, and one that moves only the time of the last
		// fetch, publish no DashboardUpdated.
		plugin.On[gh.Polled](p.Bus, nil),
	}
	if a.Projects {
		out = append(out, lease())
	}
	return out
}
