package daemon

import (
	"context"
	"slices"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/internal/store/workspace/workspacetest"
)

// blockedRuns keeps the cleanup at the removal of project "first" until gate is closed, so
// that its queues fill.
type blockedRuns struct {
	*recordingRuns
	actions []action.Action
	gate    chan struct{}
}

func (r *blockedRuns) Snapshot() *action.Snapshot {
	return &action.Snapshot{Actions: r.actions, Runs: r.runs}
}

func (r *blockedRuns) ProjectRemoved(ctx context.Context, id string) {
	if id == "first" {
		<-r.gate
		return
	}
	r.recordingRuns.ProjectRemoved(ctx, id)
}

// A cleanup whose queue dropped the one event that mattered asks what there is now, and
// leaves alone what is still there.
func TestActionCleanupRecoversDroppedEvents(t *testing.T) {
	projects := &project.Snapshot{Projects: []project.Project{{ID: "web"}}}
	threads := &thread.Snapshot{Threads: []thread.Thread{{ID: "works"}, {ID: "archived", ArchivedAt: time.Unix(1, 0)}}}
	for _, tt := range []struct {
		name                     string
		drop                     func(*bus.Bus) // fills a queue, then drops an event
		wantProjects, wantKilled []string
	}{
		{
			name: "projects",
			drop: func(b *bus.Bus) {
				for range 257 {
					bus.Publish[project.Event](b, project.WorktreeUpdated{})
				}
			},
			wantProjects: []string{"gone-action", "gone-run"},
			wantKilled:   []string{"no directory"},
		},
		{
			name: "threads",
			drop: func(b *bus.Bus) {
				for range 257 {
					bus.Publish[thread.Event](b, thread.Updated{Thread: thread.Thread{ID: "works"}})
				}
			},
			wantKilled: []string{"removed thread", "archived thread"},
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				b := bus.New()
				runs := &blockedRuns{
					recordingRuns: &recordingRuns{runs: []action.Run{
						{ID: "works", ProjectID: "web", ThreadID: "works", Worktree: "/wt/web"},
						{ID: "of no thread", ProjectID: "web", Worktree: "/wt/web"},
						{ID: "removed thread", ProjectID: "web", ThreadID: "removed", Worktree: "/wt/web"},
						{ID: "archived thread", ProjectID: "web", ThreadID: "archived", Worktree: "/wt/web"},
						{ID: "no directory", ProjectID: "web", Worktree: "/wt/gone"},
						{ID: "no project", ProjectID: "gone-run", Worktree: "/wt/other"},
					}},
					actions: []action.Action{{ID: "a1", ProjectID: "web"}, {ID: "a2", ProjectID: "gone-action"}, {ID: "a3", ProjectID: "gone-action"}},
					gate:    make(chan struct{}),
				}
				stop := startActionCleanupWith(t.Context(), discard, runs, func() *project.Snapshot { return projects },
					func() *thread.Snapshot { return threads }, b, func(path string) bool { return path == "/wt/gone" })
				defer stop()
				bus.Publish[project.Event](b, project.ProjectRemoved{ID: "first"})
				synctest.Wait()
				tt.drop(b)
				close(runs.gate)
				synctest.Wait()
				removed, killed := runs.state()
				if !slices.Equal(removed, tt.wantProjects) || !slices.Equal(killed, tt.wantKilled) {
					t.Errorf("ProjectRemoved %q, killed %q; want %q, %q", removed, killed, tt.wantProjects, tt.wantKilled)
				}
			})
		})
	}
}

// blockedWorkspaces does as blockedRuns.
type blockedWorkspaces struct {
	*workspacetest.Fake
	gate chan struct{}
}

func (w *blockedWorkspaces) ProjectRemoved(ctx context.Context, id string) error {
	if id == "first" {
		<-w.gate
	}
	return w.Fake.ProjectRemoved(ctx, id)
}

// Workspaces lose a project whose removal was dropped, and keep the others.
func TestWorkspaceProjectsRecoverDroppedEvents(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		b := bus.New()
		ws := &blockedWorkspaces{Fake: workspacetest.New(b), gate: make(chan struct{})}
		ws.Put(workspace.Workspace{ID: "w-1", Name: "a", Members: []string{"web", "api"}, DefaultPrimary: "web"})
		projects := &project.Snapshot{Projects: []project.Project{{ID: "web"}, {ID: "api"}}}
		stop := startWorkspaceProjects(t.Context(), discard, ws, func() *project.Snapshot { return projects }, b)
		defer stop()
		bus.Publish[project.Event](b, project.ProjectRemoved{ID: "first"})
		synctest.Wait()
		for range 256 {
			bus.Publish[project.Event](b, project.WorktreeUpdated{})
		}
		projects = &project.Snapshot{Projects: []project.Project{{ID: "web"}}}
		if bus.Publish[project.Event](b, project.ProjectRemoved{ID: "api"}) != 0 {
			t.Fatal("the event was not dropped")
		}
		close(ws.gate)
		synctest.Wait()
		if w, _ := ws.Snapshot().Workspace("w-1"); !slices.Equal(w.Members, []string{"web"}) {
			t.Errorf("members %v, want web alone", w.Members)
		}
	})
}
