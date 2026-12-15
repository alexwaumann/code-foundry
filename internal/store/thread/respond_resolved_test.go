package thread

import (
	"errors"
	"strings"
	"testing"
)

// Respond on a request that was answered or cancelled between a caller's read and its
// answer names how it was resolved, keeping the error kind it had (thread.respond reads
// the items again on it; docs/notes/thread-respond-resolved-requests.md).
func TestRespondNotPendingNamesResolution(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name  string
		first func(e *env, id, req string)
		again Decision
		want  error
		msg   string
	}{
		{
			name:  "allowed, then allowed again",
			first: func(e *env, id, req string) { mustRespond(t, e, id, req, Decision{Allow: true}) },
			again: Decision{Allow: true}, want: ErrNotFound, msg: "is no longer pending: allowed (allow)",
		},
		{
			name:  "allowed for the session, then denied",
			first: func(e *env, id, req string) { mustRespond(t, e, id, req, Decision{Allow: true, ForSession: true}) },
			again: Decision{}, want: ErrNotFound, msg: "is no longer pending: allowed (allow_session)",
		},
		{
			name:  "denied with a reason, then allowed",
			first: func(e *env, id, req string) { mustRespond(t, e, id, req, Decision{Message: "not now"}) },
			again: Decision{Allow: true}, want: ErrNotFound, msg: "is no longer pending: denied (deny): not now",
		},
		{
			name: "cancelled by closing the thread",
			first: func(e *env, id, _ string) {
				if err := e.m.Close(e.ctx(), id); err != nil {
					t.Fatal(err)
				}
			},
			again: Decision{Allow: true}, want: ErrFailedPrecondition, msg: "is no longer pending: cancelled: the thread was closed",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newFixtureEnv(t, "write-allow")
			s := e.create(CreateOptions{Model: "haiku", Effort: "low", PermissionMode: PermissionSupervised, InitialPrompt: "create hello.txt"})
			e.waitFor(s.ID, "permission", func(s Thread) bool { return s.Status == StatusNeedsAttention && s.PendingRequestID != "" })
			req := e.items(s.ID).Pending[0].RequestID
			tt.first(e, s.ID, req)
			_, err := e.m.Respond(e.ctx(), s.ID, req, tt.again)
			if !errors.Is(err, tt.want) || !strings.Contains(err.Error(), "request "+req+" on thread "+s.ID+" "+tt.msg) {
				t.Errorf("respond again: %v; want %v with %q", err, tt.want, tt.msg)
			}
		})
	}
	// A request the thread never had keeps the bare message.
	e := newFixtureEnv(t, "write-allow")
	s := e.create(CreateOptions{Model: "haiku", Effort: "low", PermissionMode: PermissionSupervised, InitialPrompt: "create hello.txt"})
	e.waitFor(s.ID, "permission", func(s Thread) bool { return s.PendingRequestID != "" })
	if _, err := e.m.Respond(e.ctx(), s.ID, "nope", Decision{Allow: true}); !errors.Is(err, ErrNotFound) ||
		err.Error() != "thread not found: no pending request nope on thread "+s.ID {
		t.Errorf("unknown request: %v", err)
	}
}

func mustRespond(t *testing.T, e *env, id, req string, d Decision) {
	t.Helper()
	if _, err := e.m.Respond(e.ctx(), id, req, d); err != nil {
		t.Fatal(err)
	}
}
