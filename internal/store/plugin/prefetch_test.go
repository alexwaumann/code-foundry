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
			return []Change{From(func(_ context.Context, changed func()) error {
				s.mu.Lock()
				defer s.mu.Unlock()
				s.notify = changed
				return nil
			})}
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
		// The prefetch's own second read began after the change, so the call waits for it
		// rather than reading a third time.
		"a change came just now": {func(_ *testing.T, s *source) {
			_ = s.pool.prefetch(ctx, s.at("a"))
			s.changed()
			time.Sleep(readTakes / 4)
		}, "2", readTakes * 3 / 4, 2},
		// The read under way has every change until the call: one that comes during it is for
		// the feed's next read, which the call leaves to whoever follows the value.
		"a change came during the read it waits for": {func(_ *testing.T, s *source) {
			_ = s.pool.prefetch(ctx, s.at("a"))
			s.changed()
			time.Sleep(readTakes / 4)
			go func() {
				time.Sleep(readTakes / 2)
				s.changed()
			}()
		}, "2", readTakes * 3 / 4, 3},
		// Changes that come faster than the reads end hold up nobody: the first read that has
		// every change until the call is its answer.
		"changes come faster than the reads end": {func(_ *testing.T, s *source) {
			_ = s.pool.prefetch(ctx, s.at("a"))
			s.changed()
			go func() {
				for range 8 {
					time.Sleep(readTakes / 2)
					s.changed()
				}
			}()
			time.Sleep(readTakes / 4)
		}, "2", readTakes * 3 / 4, 3},
		// A page's write just before the call, while an older read is under way: that read
		// does not have it, and the call reads itself.
		"a change came just before, during an older read": {func(_ *testing.T, s *source) {
			_ = s.pool.prefetch(ctx, s.at("a"))
			s.changed()
			time.Sleep(readTakes / 4)
			s.changed()
		}, "3", readTakes, 3},
		// The failure of a read that the call waited for is not its answer: it reads itself.
		"the read it waits for fails": {func(_ *testing.T, s *source) {
			_ = s.pool.prefetch(ctx, s.at("a"))
			s.fail(true)
			s.changed()
			time.Sleep(readTakes / 4)
			s.fail(false)
		}, "3", readTakes * 7 / 4, 3},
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
				took := time.Since(asked)
				// The reads begun until then: one that the feed begins as the call ends has.
				synctest.Wait()
				if string(got.Data) != tc.want || took != tc.after || s.reads() != tc.reads {
					t.Errorf("read %s (%v) after %s with %d reads, want %s after %s with %d", got.Data, got.Err, took, s.reads(), tc.want, tc.after, tc.reads)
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

// A change of another value of the pool says nothing of the one prefetched: the call has it at once.
func TestPrefetchAnotherValueChanged(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s, other := &source{}, &source{}
		if err := s.pool.prefetch(t.Context(), s.at("a")); err != nil {
			t.Fatal(err)
		}
		ch, err := s.pool.watch(t.Context(), other.at("b"), resourceOwner{})
		if err != nil {
			t.Fatal(err)
		}
		<-ch
		other.changed()
		synctest.Wait()
		asked := time.Now()
		if got := s.pool.read(t.Context(), s.at("a")); string(got.Data) != "1" || time.Since(asked) != 0 || s.reads() != 1 {
			t.Errorf("read %s (%v) after %s with %d reads, want the prefetched 1 at once", got.Data, got.Err, time.Since(asked), s.reads())
		}
	})
}

// A call that waits for the prefetch's read and goes away ends only its own waiting: a watch
// that joined meanwhile has that read's value, read once.
func TestPrefetchTakerGoes(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := &source{}
		if err := s.pool.prefetch(t.Context(), s.at("a")); err != nil {
			t.Fatal(err)
		}
		s.changed()
		time.Sleep(readTakes / 4)
		call, cancel := context.WithCancel(t.Context())
		took := make(chan bool, 1)
		go func() {
			_, ok := s.pool.take(call, s.at("a"))
			took <- ok
		}()
		synctest.Wait()
		ch, err := s.pool.watch(t.Context(), s.at("a"), resourceOwner{})
		if err != nil {
			t.Fatal(err)
		}
		if got := <-ch; string(got.Data) != "1" {
			t.Errorf("the watch began with %s %v, want 1", got.Data, got.Err)
		}
		time.Sleep(readTakes / 4)
		asked := time.Now()
		cancel()
		if ok := <-took; ok || time.Since(asked) != 0 {
			t.Errorf("the call that went took %v after %s", ok, time.Since(asked))
		}
		if got := <-ch; string(got.Data) != "2" || s.reads() != 2 {
			t.Errorf("the watch got %s %v after %d reads, want 2 after 2", got.Data, got.Err, s.reads())
		}
	})
}

// A watch has what was prefetched at once and follows it from there, and so does a page whose
// watch was there before the prefetch.
func TestPrefetchedWatch(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := &source{}
		if err := s.pool.prefetch(t.Context(), s.at("a")); err != nil {
			t.Fatal(err)
		}
		ch, err := s.pool.watch(t.Context(), s.at("a"), resourceOwner{})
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
