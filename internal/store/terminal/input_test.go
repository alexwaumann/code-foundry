package terminal

import (
	"errors"
	"testing"
)

// A refused bounded push queues none of its bytes: the GUI sends the same slice again
// after a full backlog (gui/frontend/src/terminal/input.ts), which is only safe because
// of this.
func TestInputQueuePushRefusedQueuesNothing(t *testing.T) {
	tests := []struct {
		name    string
		queued  int // pushed and accepted first
		push    int
		wantErr error
	}{
		{name: "fits", queued: 0, push: maxInputBacklog},
		{name: "fits exactly on top", queued: maxInputBacklog - 10, push: 10},
		{name: "one write over the cap", queued: 0, push: maxInputBacklog + 1, wantErr: ErrInputBacklog},
		{name: "over the cap with what waits", queued: maxInputBacklog - 10, push: 11, wantErr: ErrInputBacklog},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			iq := newInputQueue() // no run: nothing drains
			if tt.queued > 0 {
				if err := iq.push(make([]byte, tt.queued), true); err != nil {
					t.Fatal(err)
				}
			}
			chunks, pending := len(iq.q), iq.pending
			err := iq.push(make([]byte, tt.push), true)
			if !errors.Is(err, tt.wantErr) {
				t.Fatalf("push = %v, want %v", err, tt.wantErr)
			}
			if tt.wantErr == nil {
				return
			}
			if len(iq.q) != chunks || iq.pending != pending {
				t.Errorf("a refused push changed the queue: %d chunks %d pending, was %d %d", len(iq.q), iq.pending, chunks, pending)
			}
			// What still fits is accepted after a refusal.
			if room := maxInputBacklog - iq.pending; room > 0 {
				if err := iq.push(make([]byte, room), true); err != nil {
					t.Errorf("push of the %d bytes left = %v", room, err)
				}
			}
			if err := iq.push([]byte("r"), false); err != nil {
				t.Errorf("an unbounded push over the cap = %v", err)
			}
		})
	}
}
