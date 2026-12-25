package command_test

import (
	"context"
	"errors"
	"maps"
	"slices"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// thread.unsubscribe --all --shells (the waiting strip's Stop waiting) asks only when shells would stop, naming them, and never says it
// stops a child thread.
func TestThreadStopWaiting(t *testing.T) {
	shell := func(cmd, desc string) *v1.BackgroundShell {
		return &v1.BackgroundShell{TaskId: "b1", Command: cmd, Description: desc}
	}
	stop := commandtest.StopThreadWaiting{ThreadID: "s5", Shells: true}
	get := commandtest.GetThread{ID: "s5"}
	tests := []struct {
		name      string
		ctx       command.Context
		shells    []*v1.BackgroundShell
		confirmed bool
		wantAsk   string
		wantErr   error
		wantMsg   string
		wantReqs  []any
	}{
		{name: "no shells: no question", ctx: command.Context{ActiveThreadID: "s5"},
			wantMsg: "thread drv (s5) had nothing to stop", wantReqs: []any{get, stop}},
		{name: "a shell: it asks, naming it", ctx: command.Context{ActiveThreadID: "s5"}, shells: []*v1.BackgroundShell{shell("npm run dev", "")},
			wantAsk:  "This stops 1 background shell: npm run dev. Its other waits end too; child threads keep working.",
			wantReqs: []any{get, get, get}},
		{name: "two shells, one known by its description, one by the first line", ctx: command.Context{ActiveThreadID: "s5"},
			shells:   []*v1.BackgroundShell{shell("", "Serve the docs"), shell("make\nmake check", "")},
			wantAsk:  "This stops 2 background shells: Serve the docs, make …. Its other waits end too; child threads keep working.",
			wantReqs: []any{get, get, get}},
		{name: "confirmed: it runs", ctx: command.Context{ActiveThreadID: "s5"}, shells: []*v1.BackgroundShell{shell("npm run dev", "")}, confirmed: true,
			wantReqs: []any{stop}},
		{name: "no thread to stop", ctx: command.Context{Window: true, ActiveView: "pullrequests"}, wantErr: command.ErrInvalidArgs},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, b, _ := newLifecycleRegistry(t)
			b.Current = &v1.Thread{Id: "s5", Name: "drv", BackgroundShells: tt.shells}
			res, err := reg.Invoke(context.Background(), tt.ctx, "thread.unsubscribe", stopAll(), command.Confirmed(tt.confirmed))
			switch {
			case tt.wantErr != nil:
				if !errors.Is(err, tt.wantErr) {
					t.Fatalf("err = %v, want %v", err, tt.wantErr)
				}
				return
			case tt.wantAsk != "":
				var ce *command.ConfirmError
				if !errors.As(err, &ce) || ce.Message != tt.wantAsk || ce.Label != "Stop waiting" {
					t.Fatalf("err = %v, want the confirmation %q", err, tt.wantAsk)
				}
			case err != nil:
				t.Fatal(err)
			}
			if tt.wantMsg != "" && res.Message != tt.wantMsg {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			if got := b.Requests(); tt.wantReqs != nil && !slices.EqualFunc(got, tt.wantReqs, commandtest.Equal) {
				t.Errorf("requests = %v, want %v", got, tt.wantReqs)
			}
		})
	}
}

// stopAll is the waiting strip's Stop waiting.
func stopAll() map[string]string { return map[string]string{"all": "true", "shells": "true"} }

// A yes is tied to the shells it named: one that started since refuses and stops nothing.
// One that ended is fine, and --yes (no list) stops what runs.
func TestThreadStopWaitingBindsTheYes(t *testing.T) {
	dev := &v1.BackgroundShell{TaskId: "b1", Command: "npm run dev"}
	build := &v1.BackgroundShell{TaskId: "b3", Command: "make"}
	late := &v1.BackgroundShell{TaskId: "b2", Command: "rm -rf build"}
	stop := commandtest.StopThreadWaiting{ThreadID: "s5", Shells: true}
	tests := []struct {
		name string
		// shown are the shells asked about (default: dev alone).
		shown    []*v1.BackgroundShell
		now      []*v1.BackgroundShell
		bound    bool
		wantCode connect.Code
		wantStop bool
	}{
		{name: "the same shells", now: []*v1.BackgroundShell{dev}, bound: true, wantStop: true},
		{name: "another shell started while the question was open", now: []*v1.BackgroundShell{dev, late}, bound: true, wantCode: connect.CodeFailedPrecondition},
		{name: "a different one in its place", now: []*v1.BackgroundShell{late}, bound: true, wantCode: connect.CodeFailedPrecondition},
		{name: "the shell ended meanwhile", bound: true, wantStop: true},
		{name: "one of two shells ended meanwhile", shown: []*v1.BackgroundShell{dev, build}, now: []*v1.BackgroundShell{dev}, bound: true, wantStop: true},
		{name: "one ended and another started", shown: []*v1.BackgroundShell{dev, build}, now: []*v1.BackgroundShell{dev, late}, bound: true, wantCode: connect.CodeFailedPrecondition},
		{name: "--yes names no list", now: []*v1.BackgroundShell{dev, late}, wantStop: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, b, _ := newLifecycleRegistry(t)
			ctx := command.Context{ActiveThreadID: "s5"}
			shown := tt.shown
			if shown == nil {
				shown = []*v1.BackgroundShell{dev}
			}
			b.Current = &v1.Thread{Id: "s5", Name: "drv", BackgroundShells: shown}
			var ce *command.ConfirmError
			if _, err := reg.Invoke(context.Background(), ctx, "thread.unsubscribe", stopAll()); !errors.As(err, &ce) {
				t.Fatalf("err = %v, want the question", err)
			}
			args := stopAll()
			if tt.bound {
				maps.Copy(args, ce.Bind)
				if args["shown-digest"] == "" {
					t.Fatalf("bind %v", ce.Bind)
				}
			}
			b.Current = &v1.Thread{Id: "s5", Name: "drv", BackgroundShells: tt.now}
			_, err := reg.Invoke(context.Background(), ctx, "thread.unsubscribe", args, command.Confirmed(true))
			if connect.CodeOf(err) != tt.wantCode && (tt.wantCode != 0 || err != nil) {
				t.Fatalf("err = %v, want code %v", err, tt.wantCode)
			}
			stopped := slices.ContainsFunc(b.Requests(), func(m any) bool { return commandtest.Equal(m, stop) })
			if stopped != tt.wantStop {
				t.Errorf("stopped = %v, want %v", stopped, tt.wantStop)
			}
		})
	}
}

// A resident thread is not asked about its shells: the store refuses it, and the refusal
// must reach the palette and the CLI as itself.
func TestThreadStopWaitingResident(t *testing.T) {
	refused := connect.NewError(connect.CodeFailedPrecondition, errors.New("thread s5 is the resident ember thread"))
	reg, b, _ := newLifecycleRegistry(t)
	b.Current = &v1.Thread{Id: "s5", Kind: v1.ThreadKind_THREAD_KIND_RESIDENT, BackgroundShells: []*v1.BackgroundShell{{TaskId: "b1", Command: "x"}}}
	b.StopWaitingErr = refused
	_, err := reg.Invoke(context.Background(), command.Context{ActiveThreadID: "s5"}, "thread.unsubscribe", stopAll())
	var ce *command.ConfirmError
	if errors.As(err, &ce) {
		t.Fatalf("it asked: %q", ce.Message)
	}
	if connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatalf("err = %v, want the store's refusal", err)
	}
}

// In the GUI a resident thread is not offered the row, since the store always refuses. The CLI
// has no view, and is told why (TestThreadStopWaitingResident).
func TestThreadStopWaitingAvailability(t *testing.T) {
	regular, resident := v1.ThreadKind_THREAD_KIND_UNSPECIFIED, v1.ThreadKind_THREAD_KIND_RESIDENT
	tests := []struct {
		name     string
		ctx      command.Context
		kind     v1.ThreadKind
		err      error
		want     bool
		wantRead bool
	}{
		{name: "gui", ctx: command.Context{ActiveThreadID: "s5", Window: true, ActiveView: "thread"}, kind: regular, want: true, wantRead: true},
		{name: "gui, resident", ctx: command.Context{ActiveThreadID: "s5", Window: true, ActiveView: "thread"}, kind: resident, wantRead: true},
		{name: "gui, no such thread", ctx: command.Context{ActiveThreadID: "s5", Window: true, ActiveView: "thread"}, err: connect.NewError(connect.CodeNotFound, errors.New("gone")), wantRead: true},
		{name: "gui, no thread in view", ctx: command.Context{Window: true, ActiveView: "projects"}},
		{name: "cli", ctx: command.Context{ActiveThreadID: "s5"}, kind: regular, want: true},
		{name: "cli, resident", ctx: command.Context{ActiveThreadID: "s5"}, kind: resident, want: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, b, _ := newLifecycleRegistry(t)
			b.Current, b.GetErrs = &v1.Thread{Kind: tt.kind}, map[string]error{"s5": tt.err}
			c, _ := reg.Get("thread.unsubscribe")
			if got := c.Rows[0].When(tt.ctx); got != tt.want {
				t.Errorf("available = %v, want %v", got, tt.want)
			}
			if got := len(b.Requests()); (got == 1) != tt.wantRead || got > 1 {
				t.Errorf("%d reads of the thread, want one: %v", got, tt.wantRead)
			}
		})
	}
}
