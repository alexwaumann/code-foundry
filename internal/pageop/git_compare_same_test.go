package pageop_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A feed's read of a checkout's diff when nothing changed since the last comparison has that
// one, while a feed follows it or right after: the read after the status that a read ahead's
// follow started. The file watcher has to say that nothing changed too, since the revision
// moves for an edit of a file that was unchanged only once a status has run. A read made once
// always compares: it may come right after its own write, before anybody heard of it.
func TestDiffGetSameCheckout(t *testing.T) {
	type fixture struct {
		m        *plugin.Manager
		setMark  func(uint64)
		told     func(rev string) // the store says that the checkout may have changed
		files    func(n int, name string)
		read     func() string // once: the first file's name
		watch    func(context.Context)
		compares func() int32
	}
	start := func(t *testing.T, watched bool) fixture {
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
			m:       m,
			setMark: func(mark uint64) { git.SetTreeMark("p", "/p", mark) },
			told: func(rev string) {
				git.SetRevision("p", "/p", rev)
				synctest.Wait()
			},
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
			watch: func(ctx context.Context) {
				t.Helper()
				if _, err := m.WatchData(ctx, plugin.DataCall{Resource: "diff.get", Args: with("")}); err != nil {
					t.Fatal(err)
				}
				synctest.Wait()
			},
			compares: compares.Load,
		}
	}
	compares := func(t *testing.T, f fixture, when string, want int32) {
		t.Helper()
		if got := f.compares(); got != want {
			t.Errorf("%s: %d comparisons, want %d", when, got, want)
		}
	}
	read := func(t *testing.T, f fixture, when, name string, want int32) {
		t.Helper()
		if got := f.read(); got != name {
			t.Errorf("%s: read %q, want %q", when, got, name)
		}
		compares(t, f, when, want)
	}

	t.Run("a feed", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			f := start(t, true)
			f.watch(t.Context())
			compares(t, f, "at first", 1)
			f.told("0") // a status that found the same, as after a read ahead
			compares(t, f, "told of the same", 1)
			f.setMark(2) // the watcher heard of an edit of a file that the status found unchanged
			f.told("0")
			compares(t, f, "the watcher heard of an edit", 2)
			f.told("1")
			compares(t, f, "another revision", 3)
		})
	})
	t.Run("a read made once", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			f := start(t, true)
			f.watch(t.Context())
			compares(t, f, "the feed", 1)
			// An edit of an unchanged file that neither the watcher nor a status told of yet.
			f.files(1, "b.ts")
			read(t, f, "once, right after", "b.ts0", 2)
			read(t, f, "once again", "b.ts0", 3)
		})
	})
	t.Run("no watcher", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			f := start(t, false)
			f.watch(t.Context())
			f.told("0")
			compares(t, f, "told of the same", 2)
		})
	})
	t.Run("a long list", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			f := start(t, true)
			f.files(2001, "x")
			f.watch(t.Context())
			f.told("0")
			compares(t, f, "told of the same", 2)
		})
	})
	t.Run("for how long", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			f := start(t, true)
			read(t, f, "once", "a.ts", 1)
			time.Sleep(4 * time.Second)
			f.watch(t.Context())
			compares(t, f, "a feed soon after", 1)

			ctx, stop := context.WithCancel(t.Context())
			f.watch(ctx)
			time.Sleep(time.Minute)
			f.told("0")
			compares(t, f, "while a feed follows it", 1)
			stop()
			synctest.Wait()
			time.Sleep(4 * time.Second)
			f.watch(t.Context())
			compares(t, f, "a feed right after", 1)
		})
	})
	t.Run("dropped", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			f := start(t, true)
			read(t, f, "once", "a.ts", 1)
			time.Sleep(6 * time.Second)
			f.watch(t.Context())
			compares(t, f, "a feed once nobody followed it for a while", 2)
		})
	})
}

// A read made once, and a file that the app wrote, have what the file watcher has not told of
// yet: a real store, whose stream tells of nothing.
func TestDiffGetBeforeTheWatcher(t *testing.T) {
	r := newRepositoryWith(t, func(o *project.Options) { o.QuietStream = true })
	paths := func(v pageapi.Differences) []string {
		var out []string
		for _, it := range v.Items {
			out = append(out, it.Path)
		}
		return out
	}
	args := `{"project":"` + r.id + `","worktree":"` + r.repo + `"}`
	ch, err := r.m.WatchData(t.Context(), plugin.DataCall{Resource: "diff.get", Args: args})
	if err != nil {
		t.Fatal(err)
	}
	next := func(when string) []string {
		t.Helper()
		select {
		case res := <-ch:
			var v pageapi.Differences
			if res.Err != nil || json.Unmarshal(res.Data, &v) != nil {
				t.Fatalf("%s: %s (%v)", when, res.Data, res.Err)
			}
			return paths(v)
		case <-time.After(10 * time.Second):
			t.Fatalf("%s: the watch got nothing", when)
			return nil
		}
	}
	if got := next("at first"); slices.Contains(got, "b.txt") {
		t.Fatalf("at first: %q", got)
	}

	// Written by somebody else: the watcher has not told of it, and no status has run.
	r.write(t, "b.txt", "edited\n")
	res := r.m.ReadArtifactResource(t.Context(), "diff.get", args)
	var once pageapi.Differences
	if res.Err != nil || json.Unmarshal(res.Data, &once) != nil || !slices.Contains(paths(once), "b.txt") {
		t.Errorf("a read once, right after the edit: %s (%v)", res.Data, res.Err)
	}

	// Written by the app: the watch has it once the store showed the write (file.write waits for that).
	if err := os.WriteFile(filepath.Join(r.repo, ".gitattributes"), []byte("*.txt diff\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if shown := r.store.FileWritten(filepath.Join(r.repo, ".gitattributes")); shown != nil {
		<-shown
	}
	for {
		got := next("after the app wrote a file")
		if slices.Contains(got, ".gitattributes") {
			break
		}
	}
}
