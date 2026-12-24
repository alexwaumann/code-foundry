package command_test

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
)

func TestThreadSetupCommands(t *testing.T) {
	failed := &thread.Setup{Phase: thread.SetupFailed, Background: true}
	running := &thread.Setup{Phase: thread.SetupRunning, Background: true}
	inWindow := command.Context{ActiveThreadID: "s1", Window: true, ActiveView: "thread"}
	tests := []struct {
		name, verb, wantCall string
		ctx                  command.Context
		setup                *thread.Setup
		prep                 func(*threadtest.Fake)
		wantMsg              []string
	}{
		// thread.restart and thread.interrupt after or during a setup: the thread's setup
		// decides, and the message says which it did.
		{name: "restart after a failed setup tries it again", verb: "thread.restart", setup: failed, wantCall: "RetrySetup s1",
			wantMsg: []string{"trying the setup of thread"}},
		{name: "interrupt of a running setup cancels it", verb: "thread.interrupt", setup: running, wantCall: "CancelSetup s1",
			wantMsg: []string{"canceled the setup of thread"}},
		{name: "cancel keeping work", verb: "thread.interrupt", setup: running, wantCall: "CancelSetup s1",
			prep:    func(f *threadtest.Fake) { f.KeptWorktrees = []string{"/w/a"} },
			wantMsg: []string{"kept for the work in them: /w/a"}},
		{name: "interrupt without a setup stops the turn", verb: "thread.interrupt", wantCall: "Interrupt s1",
			wantMsg: []string{"interrupted"}},
		{name: "discard", verb: "thread.setup.discard", ctx: inWindow, setup: failed, wantCall: "DiscardSetup s1", wantMsg: []string{"discarded thread s1"}},
		{name: "discard with messages", verb: "thread.setup.discard", ctx: inWindow, setup: failed, wantCall: "DiscardSetup s1",
			prep: func(f *threadtest.Fake) {
				f.SetupDraft = thread.SetupDraft{Queued: []thread.SetupMessage{{Text: "a"}, {Text: "b"}}}
			},
			wantMsg: []string{"2 queued messages"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			b := bus.New()
			fake := threadtest.New(b)
			reg := command.NewRegistry()
			th := api.NewThread(fake, b)
			if err := command.RegisterThreadLifecycle(reg, th, &commandtest.Emitter{}); err != nil {
				t.Fatal(err)
			}
			if err := command.RegisterThread(reg, th); err != nil {
				t.Fatal(err)
			}
			fake.Put(thread.Thread{ID: "s1", Name: "fix", State: thread.StateConnected, Setup: tt.setup})
			if tt.prep != nil {
				tt.prep(fake)
			}
			ctx := tt.ctx
			if ctx.ActiveThreadID == "" {
				ctx.ActiveThreadID = "s1"
			}
			res, err := reg.Invoke(context.Background(), ctx, tt.verb, nil, command.Confirmed(true))
			if err != nil {
				t.Fatal(err)
			}
			if !slices.Contains(fake.Calls(), tt.wantCall) {
				t.Errorf("calls %q", fake.Calls())
			}
			for _, want := range tt.wantMsg {
				if !strings.Contains(res.Message, want) {
					t.Errorf("message %q", res.Message)
				}
			}
		})
	}
}
