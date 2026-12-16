package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

// source is a value that reads take a second to give: the number of the read.
type source struct {
	pool resourcePool

	mu     sync.Mutex
	count  int
	broken bool
	notify func()
}

func (s *source) reads() int   { s.mu.Lock(); defer s.mu.Unlock(); return s.count }
func (s *source) fail(is bool) { s.mu.Lock(); defer s.mu.Unlock(); s.broken = is }
func (s *source) changed() {
	s.mu.Lock()
	notify := s.notify
	s.mu.Unlock()
	notify()
}

const readTakes = time.Second

func (s *source) at(args string) pageRead {
	return pageRead{key: readKey{"op", args}, log: slog.Default(),
		read: func(ctx context.Context) (json.RawMessage, error) {
			s.mu.Lock()
			s.count++
			n, fail := s.count, s.broken
			s.mu.Unlock()
			select {
			case <-time.After(readTakes):
			case <-ctx.Done():
				return nil, ctx.Err()
			}
			if fail {
				return nil, errors.New("offline")
			}
			return json.RawMessage(strconv.Itoa(n)), nil
		},
		changes: func() []Change {
			return []Change{func(_ context.Context, changed func()) error {
				s.mu.Lock()
				defer s.mu.Unlock()
				s.notify = changed
				return nil
			}}
		},
	}
}

func TestPrefetch(t *testing.T) {
	ctx := context.Background()
	for name, tc := range map[string]struct {
		before func(*testing.T, *source)
		want   string // what a read gives then, and after how long
		after  time.Duration
		reads  int
	}{
		"nothing was prefetched": {func(*testing.T, *source) {}, "1", readTakes, 1},
		"the answer is there": {func(t *testing.T, s *source) {
			if err := s.pool.prefetch(ctx, s.at("a")); err != nil {
				t.Fatal(err)
			}
			time.Sleep(prefetchKept - time.Millisecond)
		}, "1", 0, 1},
		"it is on its way": {func(_ *testing.T, s *source) {
			go func() { _ = s.pool.prefetch(ctx, s.at("a")) }()
			time.Sleep(readTakes / 4)
		}, "1", readTakes * 3 / 4, 1},
		"the window that asked is gone": {func(t *testing.T, s *source) {
			gone, cancel := context.WithTimeout(ctx, readTakes/4)
			defer cancel()
			if err := s.pool.prefetch(gone, s.at("a")); !errors.Is(err, context.DeadlineExceeded) {
				t.Errorf("waited on: %v", err)
			}
		}, "1", readTakes * 3 / 4, 1},
		"its time is over": {func(_ *testing.T, s *source) {
			_ = s.pool.prefetch(ctx, s.at("a"))
			time.Sleep(prefetchKept)
		}, "2", readTakes, 2},
		"asked for again, it gets its time again": {func(_ *testing.T, s *source) {
			for range 3 {
				_ = s.pool.prefetch(ctx, s.at("a"))
				time.Sleep(prefetchKept / 2)
			}
		}, "1", 0, 1},
		"one call takes it": {func(t *testing.T, s *source) {
			_ = s.pool.prefetch(ctx, s.at("a"))
			if got := s.pool.read(ctx, s.at("a")); string(got.Data) != "1" {
				t.Errorf("the first call got %s %v", got.Data, got.Err)
			}
		}, "2", readTakes, 2},
		"for other arguments": {func(_ *testing.T, s *source) { _ = s.pool.prefetch(ctx, s.at("b")) }, "2", readTakes, 2},
		"others came after it": {func(_ *testing.T, s *source) {
			for i := range maxPrefetched {
				_ = s.pool.prefetch(ctx, s.at([]string{"a", fmt.Sprint(i)}[min(i, 1)]))
			}
			_ = s.pool.prefetch(ctx, s.at("last"))
		}, strconv.Itoa(maxPrefetched + 2), readTakes, maxPrefetched + 2},
		"a change came, and the next read ended": {func(_ *testing.T, s *source) {
			_ = s.pool.prefetch(ctx, s.at("a"))
			s.changed()
			time.Sleep(2 * readTakes)
		}, "2", 0, 2},
		// The prefetch's own second read started before the call, so it ends for nobody.
		"a change came just now": {func(_ *testing.T, s *source) {
			_ = s.pool.prefetch(ctx, s.at("a"))
			s.changed()
			time.Sleep(readTakes / 4)
		}, "3", readTakes, 3},
		"a change came during its read": {func(_ *testing.T, s *source) {
			go func() { _ = s.pool.prefetch(ctx, s.at("a")) }()
			time.Sleep(readTakes / 4)
			s.changed()
		}, "2", readTakes, 2},
		// Its source has been asked, and the next read asks again.
		"its arguments do not name the value": {func(t *testing.T, s *source) {
			r := s.at("a")
			r.unnamed = true
			if err := s.pool.prefetch(ctx, r); err != nil || s.reads() != 1 || len(s.pool.active)+len(s.pool.kept) > 0 {
				t.Errorf("kept after %d reads: %v", s.reads(), err)
			}
		}, "2", readTakes, 2},
		"it failed": {func(t *testing.T, s *source) {
			s.fail(true)
			if err := s.pool.prefetch(ctx, s.at("a")); err == nil || PageErrorText(err) != "offline" {
				t.Errorf("the prefetch says %v", err)
			}
			s.fail(false)
		}, "2", readTakes, 2},
		"it fails while the call waits for it": {func(_ *testing.T, s *source) {
			s.fail(true)
			go func() { _ = s.pool.prefetch(ctx, s.at("a")) }()
			time.Sleep(readTakes / 4)
			s.fail(false)
		}, "2", readTakes * 7 / 4, 2},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				s := &source{}
				tc.before(t, s)
				synctest.Wait()
				asked := time.Now()
				got := s.pool.read(ctx, s.at("a"))
				if string(got.Data) != tc.want || time.Since(asked) != tc.after || s.reads() != tc.reads {
					t.Errorf("read %s (%v) after %s with %d reads, want %s after %s with %d", got.Data, got.Err, time.Since(asked), s.reads(), tc.want, tc.after, tc.reads)
				}
				// All of it ends: nothing is read or followed for nobody.
				time.Sleep(maxReadTime + 2*prefetchKept)
				synctest.Wait()
				if len(s.pool.active)+len(s.pool.kept) > 0 {
					t.Errorf("left: %d producers, %d prefetched", len(s.pool.active), len(s.pool.kept))
				}
			})
		})
	}
}

// A watch has what was prefetched at once and follows it from there, and so does a page whose
// watch was there before the prefetch.
func TestPrefetchedWatch(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := &source{}
		if err := s.pool.prefetch(t.Context(), s.at("a")); err != nil {
			t.Fatal(err)
		}
		ch, err := s.pool.watch(t.Context(), s.at("a"), resourceOwner{artifactDocument: "doc"}, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		next := func(want string) {
			t.Helper()
			select {
			case got := <-ch:
				if string(got.Data) != want {
					t.Errorf("the watch got %s %v, want %s", got.Data, got.Err, want)
				}
			default:
				t.Errorf("the watch has nothing, want %s", want)
			}
		}
		next("1")
		time.Sleep(2 * prefetchKept)
		s.changed()
		time.Sleep(2 * readTakes)
		next("2")
		asked := time.Now()
		if err := s.pool.prefetch(t.Context(), s.at("a")); err != nil || time.Since(asked) != 0 {
			t.Errorf("read what a page has: %v after %s", err, time.Since(asked))
		}
		if got := s.pool.read(t.Context(), s.at("a")); string(got.Data) != "2" || s.reads() != 2 {
			t.Errorf("read %s after %d reads", got.Data, s.reads())
		}
	})
}
