package command_test

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// thread.snooze --snoozed=false ends a snooze or a save.
func TestThreadUnsnooze(t *testing.T) {
	needs := v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION
	at := timestamppb.New(time.Date(2099, time.January, 2, 15, 4, 0, 0, time.UTC))
	woken := &v1.Thread{Name: "drv", Status: needs, StatusReason: "snooze ended"}
	clear, unsnooze := commandtest.ClearSnoozeEnded{ID: "s5"}, command.SnoozeThreadParams{ID: "s5"}

	tests := []struct {
		name       string
		ctx        command.Context
		args       map[string]string
		current    *v1.Thread
		backendErr error
		wantErr    error
		wantCode   connect.Code
		wantMsg    string
		wantReqs   []any
	}{
		{name: "a snoozed thread", args: map[string]string{"thread": "s5"}, current: &v1.Thread{Name: "drv", SnoozedUntil: at},
			wantMsg: "unsnoozed thread drv (s5)", wantReqs: []any{clear, unsnooze}},
		{name: "a saved thread", args: map[string]string{"thread": "s5"}, current: &v1.Thread{Name: "drv", SavedAt: at},
			wantMsg: "unsnoozed thread drv (s5)", wantReqs: []any{clear, unsnooze}},
		{name: "a snoozed thread at work does not ask", args: map[string]string{"thread": "s5"},
			current: &v1.Thread{Name: "drv", SnoozedUntil: at, Status: v1.ThreadStatus_THREAD_STATUS_BUSY},
			wantMsg: "unsnoozed thread drv (s5)", wantReqs: []any{clear, unsnooze}},
		{name: "a woken thread is cleared, not unsnoozed", args: map[string]string{"thread": "s5"}, current: woken,
			wantMsg: "cleared snooze ended on thread drv (s5)", wantReqs: []any{clear}},
		{name: "a thread unsnoozing itself", ctx: command.Context{ActiveThreadID: "s5"}, current: &v1.Thread{Name: "drv", SnoozedUntil: at},
			wantMsg: "unsnoozed thread drv (s5)", wantReqs: []any{clear, command.SnoozeThreadParams{ID: "s5", ByThreadID: "s5"}}},
		{name: "no thread", wantErr: command.ErrInvalidArgs, wantReqs: []any{}},
		{name: "an unknown thread", args: map[string]string{"thread": "s5"},
			backendErr: connect.NewError(connect.CodeNotFound, errors.New("nope")), wantCode: connect.CodeNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, b, _ := newLifecycleRegistry(t)
			b.Current, b.Err = proto.CloneOf(tt.current), tt.backendErr
			res, err := reg.Invoke(context.Background(), tt.ctx, "thread.snooze", unsnoozing(tt.args))
			switch {
			case tt.wantCode != 0:
				if connect.CodeOf(err) != tt.wantCode {
					t.Fatalf("err = %v, want code %v", err, tt.wantCode)
				}
			case tt.wantErr != nil:
				if !errors.Is(err, tt.wantErr) {
					t.Fatalf("err = %v, want %v", err, tt.wantErr)
				}
			case err != nil:
				t.Fatal(err)
			}
			if res.Message != tt.wantMsg {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			if got := b.Requests(); tt.wantReqs != nil && !slices.EqualFunc(got, tt.wantReqs, commandtest.Equal) {
				t.Errorf("requests = %v, want %v", got, tt.wantReqs)
			}
		})
	}
}

// Given several (the sidebar's bulk Unsnooze) it goes past one that fails and names it.
func TestThreadUnsnoozeIDs(t *testing.T) {
	a, b, c := idle("s-aaaa11112222", "one"), idle("s-bbbb33334444", "two"), idle("s-cccc55556666", "three")
	reg, fake := newBulkRegistry(t, a, b, c)
	fake.FailIDs = map[string]error{"s-bbbb33334444": connect.NewError(connect.CodeNotFound, errors.New("thread s-bbbb33334444 not found"))}
	res, err := reg.Invoke(context.Background(), command.Context{}, "thread.snooze", map[string]string{"thread": "11112222,33334444,55556666", "snoozed": "false"})
	if err != nil {
		t.Fatal(err)
	}
	want := "unsnoozed 2 threads: s-aaaa11112222, s-cccc55556666\nfailed on 1 thread:\n  s-bbbb33334444: not_found: thread s-bbbb33334444 not found"
	if res.Message != want {
		t.Errorf("message =\n%s\nwant\n%s", res.Message, want)
	}
	batch := res.JSON.(pageapi.ThreadBatch)
	if len(batch.Done) != 2 || len(batch.Failed) != 1 || res.ExitCode == 0 {
		t.Errorf("batch %+v, exit %d", batch, res.ExitCode)
	}
}

// unsnoozing is args with snoozed=false, as the Unsnooze Thread row gives it.
func unsnoozing(args map[string]string) map[string]string {
	out := map[string]string{"snoozed": "false"}
	for k, v := range args {
		out[k] = v
	}
	return out
}
