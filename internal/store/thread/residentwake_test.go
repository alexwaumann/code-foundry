package thread

import (
	"errors"
	"path/filepath"
	"sync/atomic"
	"testing"
)

func (e *env) wakeResident() string {
	e.t.Helper()
	r, _, err := e.m.EnsureResident(e.ctx(), "ember", ResidentOptions{Cwd: filepath.Join(e.home, "residents", "ember")})
	if err != nil {
		e.t.Fatal(err)
	}
	return r.ID
}

func TestGuardedResidentWake(t *testing.T) {
	t.Parallel()
	for _, tc := range []string{"accepted", "expired", "disabled"} {
		t.Run(tc, func(t *testing.T) {
			t.Parallel()
			gate := initGate(t)
			e := newFixtureEnvAt(t, fixturePath("text-table"), []string{"CF_FAKE_CLAUDE_INIT_GATE=" + gate.path})
			t.Cleanup(gate.open)
			id := e.wakeResident()
			var expired, disabled atomic.Bool
			e.m.SetResidentGate("ember", func() error {
				if disabled.Load() {
					return ErrFailedPrecondition
				}
				return nil
			})
			msg := Message{Text: "Scheduled check", Origin: OriginWake, WakeTitle: "Follow-up", WakeJSON: `{"kind":"followup"}`, WakeGuard: func() error {
				if expired.Load() {
					return ErrFailedPrecondition
				}
				return nil
			}}
			it, err := e.m.Send(e.ctx(), id, msg)
			if err != nil || it.Origin != OriginWake || it.WakeJSON != msg.WakeJSON || it.ID == "" || it.Queued {
				t.Fatalf("cold start: %+v, %v", it, err)
			}
			expired.Store(tc == "expired")
			disabled.Store(tc == "disabled")
			gate.open()
			if tc == "accepted" {
				e.sentUser(msg.Text)
				s := e.waitFor(id, "wake handled", func(s Thread) bool { return s.HandledThrough >= it.Ordinal })
				if s.State != StateConnected {
					t.Fatalf("resident did not finish the wake: %+v", s)
				}
				if receipt, handled, err := e.m.WakeReceipt(e.ctx(), id, it.ID); err != nil || !handled || receipt.ID != it.ID {
					t.Fatalf("wake receipt = %+v, %t, %v", receipt, handled, err)
				}
				return
			}
			e.waitItems(id, "unsent wake", func(items []Item) bool {
				for _, v := range items {
					if v.ID == it.ID && v.Unsent {
						return true
					}
				}
				return false
			})
			if countSent(e, msg.Text) != 0 {
				t.Fatal("a refused wake reached Claude")
			}
		})
	}
}

func TestGuardedResidentWakeCannotSteer(t *testing.T) {
	t.Parallel()
	e := newFixtureEnvAt(t, hangFixture(t), nil)
	id := e.wakeResident()
	if _, err := e.m.Send(e.ctx(), id, Message{Text: "User turn"}); err != nil {
		t.Fatal(err)
	}
	e.waitFor(id, "user turn started", func(s Thread) bool { return s.State == StateConnected && s.Status == StatusBusy })
	msg := Message{Text: "Scheduled check", Origin: OriginWake, WakeGuard: func() error { return nil }}
	if _, err := e.m.Send(e.ctx(), id, msg); !errors.Is(err, ErrFailedPrecondition) {
		t.Fatalf("busy turn: %v", err)
	}
	if len(wakes(e.items(id).Items)) != 0 || countSent(e, msg.Text) != 0 {
		t.Fatal("busy wake was queued")
	}
	// An ordinary subscription wake can still join the running turn.
	msg.WakeGuard = nil
	if it, err := e.m.Send(e.ctx(), id, msg); err != nil || !it.Queued {
		t.Fatalf("subscription wake: %+v, %v", it, err)
	}
}

func TestGuardedResidentWakeLimit(t *testing.T) {
	t.Parallel()
	e := newEnv(t, func(o *Options) { o.WakeLimit = 1 })
	id := e.wakeResident()
	msg := Message{Text: "Scheduled check", Origin: OriginWake, WakeGuard: func() error { return nil }}
	it, err := e.m.Send(e.ctx(), id, msg)
	if err != nil {
		t.Fatal(err)
	}
	e.waitFor(id, "wake handled", func(s Thread) bool { return s.HandledThrough >= it.Ordinal })
	if _, err := e.m.Send(e.ctx(), id, msg); !errors.Is(err, ErrFailedPrecondition) || countSent(e, msg.Text) != 1 {
		t.Fatalf("over limit: %v", err)
	}
}
