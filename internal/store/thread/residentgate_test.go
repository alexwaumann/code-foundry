package thread

import (
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
)

// A resident whose gate refuses takes nothing and starts for nothing: a message, a wake
// or a start without a prompt. Nothing is written. Another thread ignores the gate, and
// a gate that passes, or none, lets the resident start as before.
func TestResidentGate(t *testing.T) {
	t.Parallel()
	off := fmt.Errorf("%w: Ember is off", ErrFailedPrecondition)
	tests := []struct {
		name    string
		gate    ResidentGateFunc
		target  string // "resident" or "plain"
		via     string // "send", "wake" or "start"
		refused bool
	}{
		{name: "message refused", gate: func() error { return off }, target: "resident", via: "send", refused: true},
		{name: "wake refused", gate: func() error { return off }, target: "resident", via: "wake", refused: true},
		{name: "start without a prompt refused", gate: func() error { return off }, target: "resident", via: "start", refused: true},
		{name: "another thread ignores it", gate: func() error { return off }, target: "plain", via: "send"},
		{name: "a passing gate", gate: func() error { return nil }, target: "resident", via: "send"},
		{name: "no gate", target: "resident", via: "send"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			r, _, err := e.m.EnsureResident(e.ctx(), "ember", ResidentOptions{Cwd: filepath.Join(e.home, "residents", "ember")})
			if err != nil {
				t.Fatal(err)
			}
			e.m.SetResidentGate("ember", tt.gate)
			id := r.ID
			if tt.target == "plain" {
				id = e.stopped("plain").ID
			}
			spawns := e.spawnCount()
			switch tt.via {
			case "send":
				_, err = e.m.Send(e.ctx(), id, Message{Text: "hello"})
			case "wake":
				_, err = e.m.Send(e.ctx(), id, Message{Text: "a worker finished", Origin: OriginWake, WakeTitle: "Worker finished"})
			case "start":
				_, err = e.m.running(e.ctx(), id)
			}
			if !tt.refused {
				if err != nil {
					t.Fatalf("refused: %v", err)
				}
				e.spec(id) // its claude started
				return
			}
			if !errors.Is(err, ErrFailedPrecondition) || !strings.Contains(err.Error(), "Ember is off") {
				t.Fatalf("err = %v, want the gate's refusal", err)
			}
			if got := e.spawnCount(); got != spawns {
				t.Errorf("spawns = %d, want %d: it started", got, spawns)
			}
			if items := e.items(id).Items; len(items) != 0 {
				t.Errorf("written: %+v", items)
			}
			if s, _ := e.m.Get(e.ctx(), id); s.State != StateDisconnected {
				t.Errorf("state = %s, want stopped", s.State)
			}
		})
	}
}

// A worker's wake to a resident turned off is dropped, not delivered later: nothing
// written, nothing started, and the subscription fired. Once the gate is gone the
// resident takes messages again.
func TestResidentGateDropsWorkerWake(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	r, _, err := e.m.EnsureResident(e.ctx(), "ember", ResidentOptions{Cwd: filepath.Join(e.home, "residents", "ember")})
	if err != nil {
		t.Fatal(err)
	}
	e.m.SetResidentGate("ember", func() error { return fmt.Errorf("%w: Ember is off", ErrFailedPrecondition) })
	kid := e.create(CreateOptions{Name: "Worker", InitialPrompt: "go", CreatedBy: r.ID, Notify: true})
	e.waitFor(kid.ID, "the worker's turn", turnOver)
	e.waitFor(r.ID, "the wake's subscription fired", func(Thread) bool {
		subs, err := e.m.Subscriptions(e.ctx(), r.ID)
		return err == nil && len(subs) == 0
	})
	e.waitDrained(r.ID)
	if items := e.items(r.ID).Items; len(items) != 0 {
		t.Errorf("written to the resident: %+v", items)
	}
	if s, _ := e.m.Get(e.ctx(), r.ID); s.State != StateDisconnected {
		t.Errorf("resident state = %s, want stopped", s.State)
	}

	e.m.SetResidentGate("ember", nil)
	if _, err := e.m.Send(e.ctx(), r.ID, Message{Text: "back"}); err != nil {
		t.Fatalf("after the gate went: %v", err)
	}
}
