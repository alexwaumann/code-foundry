package project

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/fsnotify/fsevents"
)

// The mark moves for whatever the watcher hears in the checkout's files, also where the
// revision cannot tell yet, and for nothing in git's own directories.
func TestTreeMark(t *testing.T) {
	f := newCompareFixtureWith(t, Options{PollInterval: -1, FetchInterval: -1})
	// now is the mark and the revision once the store has heard what is on disk.
	now := func() (mark uint64, rev string) {
		t.Helper()
		f.h.fsChanged()
		f.h.settle()
		mark, ok := f.h.store.TreeMark(f.id, f.path)
		if !ok {
			t.Fatal("the checkout is not watched")
		}
		rev, err := f.h.store.CheckoutRevision(t.Context(), f.id, f.path)
		if err != nil {
			t.Fatal(err)
		}
		return mark, rev
	}
	lastMark, lastRev := now()
	write := func(dir, name, text string) func() {
		return func() { writeFile(t, filepath.Join(dir, name), text) }
	}
	for _, step := range []struct {
		name      string
		do        func()
		mark, rev bool // move
	}{
		{"nothing", func() {}, false, false},
		{"git status in a terminal", func() { git(t, f.path, "status") }, false, false},
		{"git status in the main checkout", func() { git(t, f.project, "status") }, false, false},
		// What the revision cannot tell: an unchanged file is not among those it looks at.
		{"an edit of an unchanged file, and back", func() {
			write(f.path, "keep.txt", "one\nTWO\nthree?\n")()
			time.Sleep(10 * time.Millisecond) // another mtime
			write(f.path, "keep.txt", "one\nTWO\nthree\n")()
		}, true, false},
		{"a second edit of the same size of a modified file", write(f.path, "stage.txt", "staged\nAND unstaged\n"), true, true},
		{"an attribute", func() {
			if err := os.Chmod(filepath.Join(f.path, "new.txt"), 0o600); err != nil {
				t.Fatal(err)
			}
		}, true, false},
		{"an edit in another checkout", write(f.project, "keep.txt", "elsewhere\n"), false, false},
		{"a rescan of the checkout", func() {
			f.h.store.onEvents([]fsevents.Event{{Path: f.path, Flags: fsevents.MustScanSubDirs | fsevents.UserDropped}})
		}, true, false},
	} {
		t.Run(step.name, func(t *testing.T) {
			step.do()
			mark, rev := now()
			if (mark != lastMark) != step.mark || (rev != lastRev) != step.rev {
				t.Errorf("mark moved: %t, revision moved: %t; want %t, %t", mark != lastMark, rev != lastRev, step.mark, step.rev)
			}
			lastMark, lastRev = mark, rev
		})
	}
	// What the app writes itself moves the mark before anybody hears of it, without the watcher.
	for _, w := range []struct {
		name string
		do   func()
	}{
		{"a file the app wrote", func() {
			p := filepath.Join(f.path, "keep.txt")
			writeFile(t, p, "one\nTWO\nthree!\n")
			f.h.store.FileWritten(p)
		}},
		{"a git operation the app ran", func() {
			if err := f.h.store.AfterOperation(t.Context(), Operated{ProjectID: f.id, Worktree: f.path}); err != nil {
				t.Fatal(err)
			}
		}},
	} {
		t.Run(w.name, func(t *testing.T) {
			w.do()
			if mark, _ := f.h.store.TreeMark(f.id, f.path); mark == lastMark {
				t.Error("the mark did not move")
			} else {
				lastMark = mark
			}
		})
	}
	if _, ok := f.h.store.TreeMark(f.id, f.base); ok {
		t.Error("a folder that is no checkout has a mark")
	}
	if _, ok := f.h.store.TreeMark("nope", f.path); ok {
		t.Error("a checkout of another project has a mark")
	}
}

// What a stream covers is the paths of the one that runs: none before it starts, nor the
// new ones while it cannot start, nor any once it stopped.
func TestWatcherCovers(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, stop := context.WithCancel(t.Context())
		var mu sync.Mutex // what follows is the test's and the watcher's
		works, paths := false, []string{"/a"}
		set := func(does bool, to ...string) {
			mu.Lock()
			defer mu.Unlock()
			works = does
			if to != nil {
				paths = to
			}
		}
		source := func([]string, chan []fsevents.Event) (func(), error) {
			mu.Lock()
			defer mu.Unlock()
			if !works {
				return nil, os.ErrPermission
			}
			return func() {}, nil
		}
		w := newFSWatcher(slog.New(slog.DiscardHandler), source, func() []string {
			mu.Lock()
			defer mu.Unlock()
			return slices.Clone(paths)
		}, func([]fsevents.Event) {})
		go w.run(ctx)
		go w.dispatch()
		covered := func(when string, want ...string) {
			t.Helper()
			synctest.Wait()
			for _, p := range []string{"/a", "/a/x", "/b/y", "/ab"} {
				if got := w.covers(p); got != slices.Contains(want, p) {
					t.Errorf("%s: covers %s is %t", when, p, got)
				}
			}
		}
		covered("while it cannot start")
		set(true)
		time.Sleep(3 * time.Second)
		covered("once it runs", "/a", "/a/x")
		set(false, "/a", "/b")
		w.sync(ctx)
		covered("while another cannot start", "/a", "/a/x")
		set(true)
		time.Sleep(3 * time.Second)
		covered("once that runs", "/a", "/a/x", "/b/y")
		stop()
		covered("stopped")
	})
}

// The user's files of a comparison are where git finds them in the environment it runs in.
func TestUserGitFiles(t *testing.T) {
	for _, tt := range []struct {
		name string
		env  map[string]string
		want []string
	}{
		{"home", map[string]string{"HOME": "/u"}, []string{
			"/u/.config/git/config", "/u/.gitconfig", "/u/.config/git/ignore", "/u/.config/git/attributes", "/etc/gitconfig", "/etc/gitattributes",
		}},
		{"XDG", map[string]string{"HOME": "/u", "XDG_CONFIG_HOME": "/x"}, []string{
			"/x/git/config", "/u/.gitconfig", "/x/git/ignore", "/x/git/attributes", "/etc/gitconfig", "/etc/gitattributes",
		}},
		{"named", map[string]string{"HOME": "/u", "GIT_CONFIG_GLOBAL": "/g", "GIT_CONFIG_SYSTEM": "/s"}, []string{
			"/g", "/u/.config/git/ignore", "/u/.config/git/attributes", "/s",
		}},
		{"no system", map[string]string{"HOME": "/u", "GIT_CONFIG_NOSYSTEM": "1"}, []string{
			"/u/.config/git/config", "/u/.gitconfig", "/u/.config/git/ignore", "/u/.config/git/attributes",
		}},
		{"nothing", nil, []string{"/etc/gitconfig", "/etc/gitattributes"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got := userGitFiles(func(k string) (string, bool) { v, ok := tt.env[k]; return v, ok })
			if !slices.Equal(got, tt.want) {
				t.Errorf("got %q, want %q", got, tt.want)
			}
		})
	}
}
