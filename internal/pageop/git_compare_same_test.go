package pageop_test

import (
	"context"
	"encoding/json"
	"fmt"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A read of a checkout's diff when nothing changed since the last comparison has that one,
// while a feed follows it or right after: the page's read after the read ahead of the press.
// The file watcher has to say that nothing changed too, since the revision moves for an edit of
// a file that was unchanged only once a status has run.
func TestDiffGetSameCheckout(t *testing.T) {
	type fixture struct {
		git      interface{ SetTreeMark(string, string, uint64) }
		set      func(rev string)
		files    func(n int, name string)
		read     func() string // the first file's name
		compares func() int32
	}
	start := func(t *testing.T, watched bool) (fixture, *plugin.Manager) {
		d, git := oneCheckout(t)
		var compares atomic.Int32
		var list atomic.Value
		list.Store([]project.CompareChange{{Path: "a.ts", Status: "M"}})
		git.OnCompare = func(context.Context, project.CompareRequest) (project.WorktreeCompare, error) {
			compares.Add(1)
			files := list.Load().([]project.CompareChange)
			return project.WorktreeCompare{TotalFiles: len(files), Files: files}, nil
		}
		if watched {
			git.SetTreeMark("p", "/p", 1)
		}
		m := manager(t, d)
		return fixture{
			git: git,
			set: func(rev string) { git.SetRevision("p", "/p", rev) },
			files: func(n int, name string) {
				files := make([]project.CompareChange, n)
				for i := range files {
					files[i] = project.CompareChange{Path: fmt.Sprintf("%s%d", name, i), Status: "M"}
				}
				list.Store(files)
			},
			read: func() string {
				t.Helper()
				res := m.ReadArtifactResource(t.Context(), "diff.get", with(""))
				var got pageapi.Differences
				if res.Err != nil || json.Unmarshal(res.Data, &got) != nil || len(got.Items) == 0 {
					t.Fatalf("%s (%v)", res.Data, res.Err)
				}
				return got.Items[0].Path
			},
			compares: compares.Load,
		}, m
	}
	want := func(t *testing.T, f fixture, when, name string, compares int32) {
		t.Helper()
		if got := f.read(); got != name || f.compares() != compares {
			t.Errorf("%s: %q after %d comparisons, want %q after %d", when, got, f.compares(), name, compares)
		}
	}

	t.Run("nothing changed", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			f, _ := start(t, true)
			want(t, f, "at first", "a.ts", 1)
			want(t, f, "again", "a.ts", 1)
			f.set("0") // a status that found the same, as after the read ahead
			want(t, f, "told of the same", "a.ts", 1)
			f.files(1, "b.ts")
			f.git.SetTreeMark("p", "/p", 2) // an edit of a file the status found unchanged
			want(t, f, "the watcher heard of an edit", "b.ts0", 2)
			want(t, f, "and nothing since", "b.ts0", 2)
			f.files(1, "c.ts")
			f.set("1")
			want(t, f, "another revision", "c.ts0", 3)
		})
	})
	t.Run("no watcher", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			f, _ := start(t, false)
			want(t, f, "at first", "a.ts", 1)
			want(t, f, "again", "a.ts", 2)
		})
	})
	t.Run("a long list", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			f, _ := start(t, true)
			f.files(2001, "x")
			want(t, f, "at first", "x0", 1)
			want(t, f, "again", "x0", 2)
		})
	})
	t.Run("for how long", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			f, m := start(t, true)
			want(t, f, "at first", "a.ts", 1)
			time.Sleep(4 * time.Second)
			want(t, f, "soon after", "a.ts", 1)
			time.Sleep(6 * time.Second)
			want(t, f, "once nobody followed it for a while", "a.ts", 2)

			ctx, stop := context.WithCancel(t.Context())
			if _, err := m.WatchData(ctx, plugin.DataCall{Resource: "diff.get", Args: with("")}); err != nil {
				t.Fatal(err)
			}
			synctest.Wait()
			n := f.compares()
			time.Sleep(time.Minute)
			want(t, f, "while a feed follows it", "a.ts", n)
			stop()
			synctest.Wait()
			time.Sleep(4 * time.Second)
			want(t, f, "right after", "a.ts", n)
			time.Sleep(6 * time.Second)
			want(t, f, "once it is no more followed", "a.ts", n+1)
		})
	})
}
