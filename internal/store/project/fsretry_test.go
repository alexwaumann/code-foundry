package project

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/fsnotify/fsevents"
)

// A stream that cannot start is tried again by itself, less and less often, and what
// happened until it started is read: nobody has told of it.
func TestStreamIsTriedAgain(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, stop := context.WithCancel(t.Context())
		defer stop()
		var mu sync.Mutex // what follows is the test's and the watcher's
		begun := time.Now()
		var tries []time.Duration
		works := false
		paths := []string{"/a"}
		source := func([]string, chan []fsevents.Event) (func(), error) {
			mu.Lock()
			defer mu.Unlock()
			tries = append(tries, time.Since(begun))
			if !works {
				return nil, errors.New("no stream")
			}
			return func() {}, nil
		}
		var told []string
		w := newFSWatcher(slog.New(slog.DiscardHandler), source, func() []string {
			mu.Lock()
			defer mu.Unlock()
			return paths
		}, func(evs []fsevents.Event) {
			mu.Lock()
			defer mu.Unlock()
			for _, ev := range evs {
				if ev.Flags != fsevents.MustScanSubDirs {
					t.Errorf("event %+v", ev)
				}
				told = append(told, ev.Path)
			}
		})
		go w.run(ctx)
		go w.dispatch()
		want := func(when string, wantTries []time.Duration, wantTold ...string) {
			t.Helper()
			synctest.Wait()
			mu.Lock()
			defer mu.Unlock()
			if !slices.Equal(tries, wantTries) || !slices.Equal(told, wantTold) {
				t.Errorf("%s: tried at %v, told of %v; want %v, %v", when, tries, told, wantTries, wantTold)
			}
			tries, told = nil, nil
		}

		set := func(does bool) {
			mu.Lock()
			defer mu.Unlock()
			works = does
		}
		add := func(path string) {
			mu.Lock()
			paths, begun = append(slices.Clone(paths), path), time.Now()
			mu.Unlock()
			w.sync(ctx)
		}

		const s = time.Second
		time.Sleep(3 * time.Minute)
		want("while it fails", []time.Duration{0, 2 * s, 6 * s, 14 * s, 30 * s, 62 * s, 122 * s})
		set(true)
		time.Sleep(time.Minute)
		want("once it works", []time.Duration{182 * s}, "/a")
		time.Sleep(time.Hour)
		want("later", nil)

		// Another folder: the one that has been watched all along has nothing to catch up on.
		set(false)
		add("/b")
		set(true)
		time.Sleep(time.Minute)
		want("with one more folder", []time.Duration{0, 2 * s}, "/b")
		// A stream that starts at once has nothing to catch up on either.
		add("/c")
		want("with a third", []time.Duration{0})
	})
}
