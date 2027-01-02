package daemon

import (
	"io"
	"log/slog"
	"maps"
	"testing"
	"testing/synctest"

	"github.com/alexwaumann/code-foundry/internal/bus"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
)

// placesLayout has a Projects tab (one per space) in each of three spaces: on project web (with a
// worktree's row asked for), on workspace shop, and on project api.
func placesLayout() *core.State {
	space := func(n, name string, params map[string]string) *core.Space {
		tb := &core.Tab{ID: "t-" + n, Kind: "projects", Key: "projects", Params: params}
		return &core.Space{ID: "sp-" + n, Name: name, Focus: "p-" + n, Root: &core.Node{T: core.NodePane, ID: "p-" + n, Active: tb.ID, Tabs: []*core.Tab{tb}}}
	}
	return &core.State{
		V: core.Version, CurrentSpace: "sp-web", DefaultSpace: "sp-web",
		Spaces: []*core.Space{
			space("web", "Main", map[string]string{"project": "web", "worktree": "/src/web-fix"}),
			space("shop", "Two", map[string]string{"workspace": "shop"}),
			space("api", "Three", map[string]string{"project": "api"}),
		},
	}
}

// params is each Projects tab's params after the ops.
func paramsAfter(t *testing.T, ops []core.Op) map[string]map[string]string {
	t.Helper()
	st := placesLayout()
	for _, op := range ops {
		next, _, err := core.Apply(st, op, nil)
		if err != nil {
			t.Fatalf("%s: %v", op.OpName(), err)
		}
		st = next
	}
	out := map[string]map[string]string{}
	for _, id := range []string{"t-web", "t-shop", "t-api"} {
		_, _, tb := st.FindTab(id)
		out[id] = maps.Clone(tb.Params)
	}
	return out
}

func TestSweepPlaces(t *testing.T) {
	web, api := project.Project{ID: "web"}, project.Project{ID: "api"}
	shop := workspace.Workspace{ID: "shop"}
	all := map[string]map[string]string{
		"t-web":  {"project": "web", "worktree": "/src/web-fix"},
		"t-shop": {"workspace": "shop"},
		"t-api":  {"project": "api"},
	}
	tests := []struct {
		name       string
		projects   *project.Snapshot
		workspaces *workspace.Snapshot
		want       map[string]map[string]string
	}{
		{"all there", &project.Snapshot{Projects: []project.Project{web, api}}, &workspace.Snapshot{Workspaces: []workspace.Workspace{shop}}, all},
		{"a project gone takes its worktree with it", &project.Snapshot{Projects: []project.Project{api}}, &workspace.Snapshot{Workspaces: []workspace.Workspace{shop}},
			map[string]map[string]string{"t-web": {}, "t-shop": {"workspace": "shop"}, "t-api": {"project": "api"}}},
		{"a workspace gone", &project.Snapshot{Projects: []project.Project{web, api}}, &workspace.Snapshot{Workspaces: []workspace.Workspace{{ID: "other"}}},
			map[string]map[string]string{"t-web": all["t-web"], "t-shop": {}, "t-api": {"project": "api"}}},
		{"a project whose folder is gone is still there", &project.Snapshot{Projects: []project.Project{{ID: "web", Error: "its folder is not there: moved or deleted"}, api}}, nil, all},
		{"lists not known: nothing cleared", nil, nil, all},
		{"empty lists: nothing cleared", &project.Snapshot{}, &workspace.Snapshot{}, all},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := paramsAfter(t, sweepPlaces(placesLayout(), tt.projects, tt.workspaces))
			for id, want := range tt.want {
				if !maps.Equal(got[id], want) {
					t.Errorf("%s params = %v, want %v", id, got[id], want)
				}
			}
		})
	}
}

// A project unregistered or a workspace removed while the daemon runs: its Projects tabs go back
// to the overview at once, in every space.
func TestLayoutPlacesFollowRemovals(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		b := bus.New()
		l := layouttest.New(b)
		l.Put(placesLayout())
		projects := &project.Snapshot{Projects: []project.Project{{ID: "web"}, {ID: "api"}}}
		workspaces := &workspace.Snapshot{Workspaces: []workspace.Workspace{{ID: "shop"}}}
		stop := startLayoutPlaces(t.Context(), slog.New(slog.NewTextHandler(io.Discard, nil)), l,
			func() *project.Snapshot { return projects }, func() *workspace.Snapshot { return workspaces }, b)
		defer stop()
		params := func(id string) map[string]string {
			_, _, tb := l.Snapshot().State.FindTab(id)
			return tb.Params
		}

		bus.Publish[project.Event](b, project.ProjectRemoved{ID: "web"})
		synctest.Wait()
		if p := params("t-web"); len(p) != 0 {
			t.Errorf("t-web params after web went = %v, want none", p)
		}
		if p := params("t-api"); p["project"] != "api" {
			t.Errorf("t-api params = %v, want api's kept", p)
		}

		bus.Publish[workspace.Event](b, workspace.Removed{ID: "shop"})
		synctest.Wait()
		if p := params("t-shop"); len(p) != 0 {
			t.Errorf("t-shop params after shop went = %v, want none", p)
		}
	})
}
