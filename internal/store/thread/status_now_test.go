package thread

import (
	"testing"
	"time"
)

// The thread says what the user did to it as soon as the store has done it: it works once a
// message went out, and no longer waits once its question is answered. What streams from
// Claude still waits for the debounce.
func TestStatusAfterTheUserActs(t *testing.T) {
	t.Parallel()
	start := func(t *testing.T, debounce time.Duration) (*env, string) {
		e := newFixtureEnvAt(t, fixturePath("write-allow"), nil, func(o *Options) { o.StatusDebounce = debounce })
		s := e.create(CreateOptions{PermissionMode: PermissionSupervised})
		e.waitFor(s.ID, "connected", func(s Thread) bool { return s.State == StateConnected })
		if got := e.snapshot(s.ID).Status; got == StatusBusy {
			t.Fatalf("status %v before anything was sent", got)
		}
		if _, err := e.m.Send(e.ctx(), s.ID, Message{Text: "write"}); err != nil {
			t.Fatal(err)
		}
		return e, s.ID
	}
	t.Run("a message", func(t *testing.T) {
		t.Parallel()
		e, id := start(t, time.Hour) // nothing that waits for it is seen here
		if got := e.snapshot(id).Status; got != StatusBusy {
			t.Errorf("status %v once the message was sent, want busy", got)
		}
		e.waitItems(id, "permission", func([]Item) bool { return len(e.items(id).Pending) > 0 })
		if got := e.snapshot(id).Status; got != StatusBusy {
			t.Errorf("status %v at what Claude streamed, want it to wait for the debounce", got)
		}
	})
	t.Run("an answer", func(t *testing.T) {
		t.Parallel()
		e, id := start(t, 300*time.Millisecond)
		e.waitFor(id, "permission", func(s Thread) bool { return s.Status == StatusNeedsAttention })
		if _, err := e.m.Respond(e.ctx(), id, e.items(id).Pending[0].RequestID, Decision{Allow: true}); err != nil {
			t.Fatal(err)
		}
		if got := e.snapshot(id).Status; got == StatusNeedsAttention {
			t.Errorf("status %v once the question was answered", got)
		}
	})
}
