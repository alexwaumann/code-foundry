package thread

import (
	"context"
	"slices"
	"testing"
	"time"
)

// seen reports whether the user sees thread id now: it has a viewer and presence is attended.
func seen(m *Manager, id string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.viewers[id] > 0 && m.attended()
}

// The seen hook hears when a viewer opens the thread (attended by default).
func TestSeenHook(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	s := e.stopped("watched")
	var heard []string
	e.m.AddSeenHook(func(id string) { heard = append(heard, id) })
	if seen(e.m, s.ID) {
		t.Fatal("Seen before a viewer")
	}
	ctx, cancel := context.WithCancel(context.Background())
	if _, err := e.m.WatchItems(ctx, s.ID); err != nil {
		t.Fatal(err)
	}
	if !seen(e.m, s.ID) || !slices.Equal(heard, []string{s.ID}) {
		t.Fatalf("with a viewer: Seen = %v, hook heard %v", seen(e.m, s.ID), heard)
	}
	cancel()
	deadline := time.Now().Add(5 * time.Second)
	for seen(e.m, s.ID) {
		if time.Now().After(deadline) {
			t.Fatal("still seen after the viewer left")
		}
		time.Sleep(5 * time.Millisecond)
	}
}
