package command_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A thread putting itself away mid-turn: asked nothing, told an archive waits, and the
// daemon told who asks. A snooze never waits nor asks: it cuts nothing off. Every other
// caller is as before.
func TestThreadPutsItselfAway(t *testing.T) {
	connected := v1.ThreadState_THREAD_STATE_CONNECTED
	busy := &v1.Thread{Name: "drv", State: connected, Status: v1.ThreadStatus_THREAD_STATUS_BUSY, StatusReason: "working"}
	asking := &v1.Thread{Name: "drv", State: connected, Status: v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION, StatusReason: "permission: Bash ls"}
	background := &v1.Thread{Name: "drv", State: connected, Status: v1.ThreadStatus_THREAD_STATUS_IDLE, BackgroundShellsRunning: 1}
	self := command.Context{ActiveThreadID: "s5"}
	other := command.Context{ActiveThreadID: "s9"}
	gui := command.Context{ActiveThreadID: "s5", Window: true, ActiveView: "thread"}
	archive := map[string]string{"thread": "s5", "archived": "true"}
	save := map[string]string{"thread": "s5", "save": "true"}
	snooze := map[string]string{"thread": "s5", "at": "2099-01-02T15:04:00Z"}

	tests := []struct {
		name    string
		verb    string
		ctx     command.Context
		args    map[string]string
		current *v1.Thread
		cascade []*v1.Thread
		wantAsk string // a part of the confirmation; "" when it ran
		wantMsg string // a part of the message
		wantBy  string
		wantDo  string // the --json action of a deferred one
	}{
		{name: "archive mid-turn", verb: "thread.archive", ctx: self, args: archive, current: busy,
			wantMsg: "will archive thread drv (s5) when this turn ends", wantBy: "s5", wantDo: "archive"},
		{name: "archive at a prompt of its own", verb: "thread.archive", ctx: self, args: archive, current: asking,
			wantMsg: "will archive thread drv (s5) when this turn ends", wantBy: "s5", wantDo: "archive"},
		{name: "snooze mid-turn", verb: "thread.snooze", ctx: self, args: snooze, current: busy,
			wantMsg: "snoozed thread drv (s5) until", wantBy: "s5"},
		{name: "snooze with the context's id mid-turn", verb: "thread.snooze", ctx: self, args: map[string]string{"at": "2099-01-02T15:04:00Z"}, current: busy,
			wantMsg: "snoozed thread drv (s5) until", wantBy: "s5"},
		{name: "save mid-turn", verb: "thread.snooze", ctx: self, args: save, current: busy,
			wantMsg: "saved thread drv (s5) for later", wantBy: "s5"},
		// Deferring spares the thread its own turn, not the threads below it.
		{name: "archive still asks about hidden children working", verb: "thread.archive", ctx: self, args: archive, current: busy,
			cascade: []*v1.Thread{{Id: "s6", State: connected, Status: v1.ThreadStatus_THREAD_STATUS_BUSY}},
			wantAsk: "1 hidden child thread is still working"},
		// Not mid-turn it is the plain call, and background work is cut off by it: it asks.
		{name: "archive after the turn asks about background work", verb: "thread.archive", ctx: self, args: archive, current: background,
			wantAsk: "background shell is running"},
		{name: "snooze after the turn does not ask about background work", verb: "thread.snooze", ctx: self, args: snooze, current: background,
			wantMsg: "snoozed thread drv (s5) until", wantBy: "s5"},
		// Another thread's archive cuts the turn off, and still asks; the GUI's is undone from its
		// message, and does not. Their snoozes do not ask.
		{name: "another thread archiving asks", verb: "thread.archive", ctx: other, args: archive, current: busy, wantAsk: "archiving ends the turn"},
		{name: "another thread snoozing does not ask", verb: "thread.snooze", ctx: other, args: snooze, current: busy, wantMsg: "snoozed thread drv (s5) until", wantBy: "s9"},
		{name: "the GUI archiving does not ask", verb: "thread.archive", ctx: gui, args: archive, current: busy, wantMsg: "archived thread drv (s5)"},
		{name: "the GUI snoozing does not ask", verb: "thread.snooze", ctx: gui, args: snooze, current: busy, wantMsg: "snoozed thread drv (s5) until"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, b, _ := newLifecycleRegistry(t)
			b.Current, b.Deferred, b.Cascade = tt.current, true, map[string][]*v1.Thread{"s5": tt.cascade}
			res, err := reg.Invoke(context.Background(), tt.ctx, tt.verb, tt.args)
			if tt.wantAsk != "" {
				var ce *command.ConfirmError
				if !errors.As(err, &ce) || !strings.Contains(ce.Message, tt.wantAsk) {
					t.Fatalf("err = %v, want a confirmation with %q", err, tt.wantAsk)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(res.Message, tt.wantMsg) {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			d, _ := res.JSON.(pageapi.ThreadBatch)
			switch {
			case tt.wantDo == "" && len(d.Deferred) > 0:
				t.Errorf("json = %+v, want it done now", res.JSON)
			case tt.wantDo != "" && !slices.Equal(d.Deferred, []string{"s5"}):
				t.Errorf("json = %+v, want deferred %s of s5", res.JSON, tt.wantDo)
			}
			by := ""
			for _, m := range b.Requests() {
				switch r := m.(type) {
				case commandtest.ArchiveThread:
					by = r.ByThreadID
				case command.SnoozeThreadParams:
					by = r.ByThreadID
				}
			}
			if by != tt.wantBy {
				t.Errorf("by_thread_id = %q, want %q", by, tt.wantBy)
			}
		})
	}
}

// Who asks reaches the daemon only from the CLI: the GUI's context thread is the one in
// view, not a caller. A confirmed call from the GUI is the plain call.
func TestPutAwayByThread(t *testing.T) {
	tests := []struct {
		name string
		ctx  command.Context
		want string
	}{
		{"the thread itself", command.Context{ActiveThreadID: "s5"}, "s5"},
		{"another thread", command.Context{ActiveThreadID: "s9"}, "s9"},
		{"the GUI", command.Context{ActiveThreadID: "s5", Window: true, ActiveView: "thread"}, ""},
		{"a plugin about the thread", command.Context{ActiveThreadID: "s5", Origin: command.OriginPlugin}, ""},
		{"a terminal outside any thread", command.Context{}, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, b, _ := newLifecycleRegistry(t)
			if _, err := reg.Invoke(context.Background(), tt.ctx, "thread.archive", map[string]string{"thread": "s5", "archived": "true"}, command.Confirmed(true)); err != nil {
				t.Fatal(err)
			}
			for _, m := range b.Requests() {
				if r, ok := m.(commandtest.ArchiveThread); ok && r.ByThreadID != tt.want {
					t.Errorf("by_thread_id = %q, want %q", r.ByThreadID, tt.want)
				}
			}
		})
	}
}

// Among several, the thread's own archive is deferred like a lone one, and says so; the rest
// happen now. It takes no question of its own, the others' still count.
func TestThreadArchivesItselfAmongIDs(t *testing.T) {
	reg, b, _ := newLifecycleRegistry(t)
	b.Deferred = true
	b.Current = &v1.Thread{State: v1.ThreadState_THREAD_STATE_DISCONNECTED}
	res, err := reg.Invoke(context.Background(), command.Context{ActiveThreadID: "s5"}, "thread.archive", map[string]string{"thread": "s5,s6"}, command.Confirmed(true))
	if err != nil {
		t.Fatal(err)
	}
	out, ok := res.JSON.(pageapi.ThreadBatch)
	if !ok || len(out.Done) != 2 || len(out.Deferred) != 1 || out.Deferred[0] != "s5" {
		t.Errorf("json = %+v", res.JSON)
	}
	if !strings.Contains(res.Message, "s5: when this turn ends") {
		t.Errorf("message = %q", res.Message)
	}
}
