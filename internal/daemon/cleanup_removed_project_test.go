package daemon

import (
	"context"
	"io"
	"log/slog"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// A worktree-mode thread's checkout of a project that is no longer registered goes by its path
// when the thread is archived, since no cleanup of a project reaches it; a thread that did not
// make its worktree leaves it, and what holds it is asked.
func TestArchiveCleanupOfARemovedProject(t *testing.T) {
	const wt = "/wt/api/feat-x"
	for _, tt := range []struct {
		name   string
		thread thread.Thread
		co     thread.Checkout
		others []thread.Thread
		want   []string
		hold   string
	}{
		{name: "its worktree", thread: thread.Thread{ID: "s-1", CreatedWorktree: true, Branch: "feat/x"},
			co: thread.Checkout{ProjectID: "api", Path: wt, Recorded: true, Primary: true}, want: []string{"api " + wt}},
		{name: "a folder it did not make", thread: thread.Thread{ID: "s-1"},
			co: thread.Checkout{ProjectID: "api", Path: wt, Recorded: true, Primary: true}},
		{name: "a path it did not record", thread: thread.Thread{ID: "s-1", CreatedWorktree: true, Branch: "feat/x"},
			co: thread.Checkout{ProjectID: "api", Path: wt, Primary: true}},
		{name: "missing", thread: thread.Thread{ID: "s-1", CreatedWorktree: true, Branch: "feat/x"},
			co: thread.Checkout{ProjectID: "api", Path: wt, Recorded: true, Primary: true, Missing: true}},
		{name: "another thread in it", thread: thread.Thread{ID: "s-1", CreatedWorktree: true, Branch: "feat/x"},
			co:     thread.Checkout{ProjectID: "api", Path: wt, Recorded: true, Primary: true},
			others: []thread.Thread{{ID: "s-2", Name: "Other", ProjectID: "api", WorktreePath: wt}},
			want:   []string{"api " + wt}, hold: "Other"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			archived := tt.thread
			archived.ProjectID, archived.ArchivedAt = "api", time.Now()
			snap := &thread.Snapshot{Threads: append([]thread.Thread{archived}, tt.others...)}
			var asked []string
			hold := ""
			c := &archiveCleaner{
				log: slog.New(slog.NewTextHandler(io.Discard, nil)), projects: &cleanupProjects{},
				checkouts: func(thread.Thread) []thread.Checkout { return []thread.Checkout{tt.co} },
				threads:   func() *thread.Snapshot { return snap }, terminals: func() []terminal.Terminal { return nil },
				unregistered: func(_ context.Context, id, path string, h func(string) string, _ func(context.Context, project.Worktree)) project.RemovedWorktree {
					asked = append(asked, id+" "+path)
					hold = h(path)
					return project.RemovedWorktree{Path: path, Removed: hold == ""}
				},
			}
			c.ctx, c.cancel = context.WithCancel(context.Background())
			c.archived(archived)
			c.wg.Wait()
			c.stop()
			if !slices.Equal(asked, tt.want) {
				t.Errorf("finished %q, want %q", asked, tt.want)
			}
			if tt.hold != "" && !strings.Contains(hold, tt.hold) {
				t.Errorf("held by %q, want %q in it", hold, tt.hold)
			}
		})
	}
}
