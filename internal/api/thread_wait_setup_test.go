package api

import (
	"context"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// A setup that stops ends the wait of a message queued for it (thread send --wait): no turn
// will read the message by itself, so nothing Claude logs would end it.
func TestWaitEndsWithTheSetup(t *testing.T) {
	stopped := func(phase thread.SetupPhase, status thread.Status, reason string) thread.Thread {
		return thread.Thread{ID: "s1", State: thread.StateDisconnected, Status: status, StatusReason: reason, Setup: &thread.Setup{Phase: phase}}
	}
	running := thread.Thread{ID: "s1", State: thread.StateStarting, Status: thread.StatusBusy, StatusReason: thread.ReasonSettingUp, Setup: &thread.Setup{Phase: thread.SetupRunning}}
	tests := []struct {
		name  string
		then  thread.Thread
		early bool // it stopped before the wait began
	}{
		{"it failed", stopped(thread.SetupFailed, thread.StatusError, thread.ReasonSetupFailed), false},
		{"it was cancelled", stopped(thread.SetupCancelled, thread.StatusIdle, thread.ReasonSetupCancelled), false},
		{"it had failed already", stopped(thread.SetupFailed, thread.StatusError, thread.ReasonSetupFailed), true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			fake, c := newThreadServer(t)
			fake.Put(running)
			fake.PutItems("s1", thread.Item{ID: "u1", Ordinal: 1, Kind: thread.KindUserMessage, Text: "hi", Queued: true})
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			if tt.early {
				fake.Put(tt.then)
			}
			type answer struct {
				res *connect.Response[v1.WaitThreadResponse]
				err error
			}
			done := make(chan answer, 1)
			go func() {
				res, err := c.Wait(ctx, connect.NewRequest(&v1.WaitThreadRequest{Id: "s1", After: "u1"}))
				done <- answer{res, err}
			}()
			if !tt.early {
				select {
				case a := <-done:
					t.Fatalf("the wait ended while the setup runs: %+v, %v", a.res, a.err)
				case <-time.After(50 * time.Millisecond):
				}
				fake.Put(tt.then)
			}
			a := <-done
			if a.err != nil {
				t.Fatalf("the wait did not end: %v", a.err)
			}
			if got := a.res.Msg.GetThread().GetStatusReason(); got != tt.then.StatusReason || a.res.Msg.GetTimedOut() {
				t.Errorf("answer = %+v, want status reason %q", a.res.Msg, tt.then.StatusReason)
			}
		})
	}
}
