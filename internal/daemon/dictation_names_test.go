package daemon

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/store/dictation"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

func TestDictationNamesPlace(t *testing.T) {
	at := func(min int) time.Time { return time.Date(2026, 12, 22, 9, min, 0, 0, time.UTC) }
	projects := &project.Snapshot{Projects: []project.Project{
		{ID: "web", Path: "/web", Git: true, DefaultBranch: "main", Worktrees: []project.Worktree{
			{ProjectID: "web", Path: "/web", Branch: "main"}, {ProjectID: "web", Path: "/wt/alpha", Branch: "feat/quokka"},
		}},
		{ID: "api", Path: "/api", Git: true, DefaultBranch: "main"},
	}}
	threads := &thread.Snapshot{Threads: []thread.Thread{
		{ID: "a", ProjectID: "web", ProjectIDs: []string{"web"}, WorktreePath: "/wt/alpha", Name: "Teach numbat", LastActivityAt: at(1)},
		{ID: "b", ProjectID: "web", ProjectIDs: []string{"web"}, WorktreePath: "/web", Name: "please look at bilby", NameProvisional: true, LastActivityAt: at(2)},
		{ID: "c", ProjectID: "api", ProjectIDs: []string{"api"}, WorktreePath: "/api", Name: "Fix potoroo", LastActivityAt: at(3)},
		{ID: "worker", ParentID: "a", ProjectID: "web", ProjectIDs: []string{"web"}, WorktreePath: "/web", Name: "Port bettong", LastActivityAt: at(4)},
		{ID: "loose", Name: "Ask wombat", LastActivityAt: at(5)},
		{ID: "gone", ProjectID: "web", ProjectIDs: []string{"web"}, Name: "Drop dunnart", LastActivityAt: at(6), ArchivedAt: at(7)},
	}}
	for _, tc := range []struct {
		name      string
		at        dictation.Place
		dir       string
		has, lack []string
	}{
		{name: "a thread's composer, in its own checkout", at: dictation.Place{ThreadID: "a"}, dir: "/wt/alpha",
			has: []string{"numbat", "quokka", "bettong"}, lack: []string{"potoroo", "bilby", "dunnart", "main", "wombat"}},
		{name: "a composer without a thread", at: dictation.Place{ProjectID: "web"}, dir: "/web",
			has: []string{"numbat", "bettong"}, lack: []string{"potoroo", "dunnart"}},
		{name: "another app: the project the user worked in last", dir: "/api",
			has: []string{"potoroo"}, lack: []string{"numbat", "bettong", "wombat"}},
		{name: "a thread without a project", at: dictation.Place{ThreadID: "loose"}},
		{name: "a thread that is gone", at: dictation.Place{ThreadID: "none"}},
		{name: "a project that is gone", at: dictation.Place{ProjectID: "none"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var dir string
			got := nameSources{
				projects: func() *project.Snapshot { return projects },
				threads:  func() *thread.Snapshot { return threads },
				include:  func() []string { return nil },
				files: func(_ context.Context, sources []fsx.Source) ([][]fsx.FileEntry, bool, error) {
					dir = sources[0].Dir
					return [][]fsx.FileEntry{{{Path: "x/potto.go"}, {Path: "x/potto_test.go"}, {Path: "y/potto.ts"}, {Path: "y/kowari.ts"}}}, false, nil
				},
			}.names(context.Background(), tc.at)
			if dir != tc.dir {
				t.Errorf("files of %q, want %q", dir, tc.dir)
			}
			if tc.dir == "" {
				if len(got) > 0 {
					t.Errorf("names %v", got)
				}
				return
			}
			for _, w := range append(tc.has, "potto") {
				if !slices.ContainsFunc(got, func(g string) bool { return g == w }) {
					t.Errorf("no %s in %v", w, got)
				}
			}
			for _, w := range append(tc.lack, "kowari") {
				if slices.Contains(got, w) {
					t.Errorf("%s in %v", w, got)
				}
			}
		})
	}
}
