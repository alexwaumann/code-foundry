package command_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
)

// The thread the window shows next (docs/notes/next-thread-after-close.md): seeded's Main shows
// only thread A, so A's close with --next puts B's tab in A's place.
const (
	closedA = "s-aaaa00000001"
	nextB   = "s-bbbb00000002"
)

// strip is pane's tabs as "kind:thread" (or the kind alone), its active one starred.
func strip(st *core.State, pane string) string {
	_, p := st.FindPane(pane)
	if p == nil {
		return "(gone)"
	}
	var out []string
	for _, tb := range p.Tabs {
		s := tb.Kind
		if tb.Thread != "" {
			s += ":" + tb.Thread
		}
		if tb.ID == p.Active {
			s += "*"
		}
		out = append(out, s)
	}
	return strings.Join(out, " ")
}

// tab.close, thread.close and pane.close given --next: the next thread's tab takes the closed
// thread's place, with the focus; without it, the close is as before.
func TestCloseVerbsOpenTheNextThread(t *testing.T) {
	tests := []struct {
		name string
		args map[string]string
		want string // p-left's strip after
	}{
		{"tab.close", map[string]string{"tab": "t-a", "next": nextB}, "thread:" + nextB + "* prs"},
		{"thread.close", map[string]string{"id": closedA, "next": nextB}, "thread:" + nextB + "* prs"},
		{"pane.close", map[string]string{"pane": "p-left", "next": nextB}, "thread:" + nextB + "*"},
		{"tab.close", map[string]string{"tab": "t-a"}, "prs*"},
		{"pane.close", map[string]string{"pane": "p-left"}, "(gone)"},
	}
	for _, tt := range tests {
		t.Run(tt.name+" "+tt.args["next"], func(t *testing.T) {
			f := newLayoutFixture(t)
			res := f.must(t, fromCLI, tt.name, tt.args) // the app gets no message: the layout shows it
			st := f.state()
			if got := strip(st, "p-left"); got != tt.want {
				t.Errorf("p-left: %s, want %s", got, tt.want)
			}
			if tt.args["next"] == "" {
				return
			}
			if !strings.Contains(res.Message, "thread "+nextB+" opened in its place") {
				t.Errorf("message %q does not say the next thread opened", res.Message)
			}
			if f.focus() != "sp-main/p-left/"+core.ThreadTab(st, nextB) {
				t.Errorf("focus %s, want the next thread's tab in p-left", f.focus())
			}
			if _, p := st.FindPane("p-right"); p != nil {
				t.Errorf("A's linked diff is still open: %+v", p.Tabs)
			}
		})
	}
}

// failSnooze is a thread backend whose snooze fails.
type failSnooze struct{ *commandtest.Thread }

func (failSnooze) Snooze(context.Context, *connect.Request[v1.SnoozeThreadRequest]) (*connect.Response[v1.SnoozeThreadResponse], error) {
	return nil, connect.NewError(connect.CodeInternal, errors.New("no"))
}

// lifecycle is the thread verbs over a fake backend and seeded's layout.
func lifecycle(t *testing.T, b command.ThreadBackend) (*command.Registry, *layouttest.Fake) {
	t.Helper()
	store := layouttest.New(nil)
	store.Put(seeded())
	reg := command.NewRegistry()
	if err := command.RegisterThreadLifecycle(reg, b, &commandtest.Emitter{}, command.WithLayout(store)); err != nil {
		t.Fatal(err)
	}
	return reg, store
}

// A put-away from the app with --next does its layout part before the thread's: the archive or
// removal closes A's tab for B's (the daemon's glue then finds it gone), the snooze closes it as
// a snooze does, remembering where it was. An unsnooze, and a put-away the next thread cannot
// follow (another thread open), leave the layout to the glue.
func TestPutAwaysOpenTheNextThread(t *testing.T) {
	withB := "thread:" + nextB + "* prs"
	tests := []struct {
		name string
		cmd  string
		args map[string]string
		seed func(st *core.State)
		want string
	}{
		{"archive", "thread.archive", map[string]string{"id": closedA, "archived": "true", "next": nextB}, nil, withB},
		{"archive toggles", "thread.archive", map[string]string{"id": closedA, "next": nextB}, nil, withB},
		{"remove", "thread.remove", map[string]string{"id": closedA, "next": nextB}, nil, withB},
		{"snooze", "thread.snooze", map[string]string{"id": closedA, "until": "1h", "next": nextB}, nil, withB},
		{"save", "thread.snooze", map[string]string{"id": closedA, "save": "true", "next": nextB}, nil, withB},
		{"unarchive", "thread.archive", map[string]string{"id": closedA, "archived": "false", "next": nextB}, nil, "thread:" + closedA + "* prs"},
		{"unsnooze", "thread.snooze", map[string]string{"id": closedA, "clear": "true", "next": nextB}, nil, "thread:" + closedA + "* prs"},
		{"archive without next", "thread.archive", map[string]string{"id": closedA, "archived": "true"}, nil, "thread:" + closedA + "* prs"},
		{"archive, another thread open", "thread.archive", map[string]string{"id": closedA, "archived": "true", "next": nextB}, func(st *core.State) {
			_, p := st.FindPane("p-right")
			p.Tabs = append(p.Tabs, &core.Tab{ID: "t-c", Kind: "thread", Thread: "s-cccc00000003", Key: "thread:s-cccc00000003"})
		}, "thread:" + closedA + "* prs"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			b := &commandtest.Thread{}
			reg, store := lifecycle(t, b)
			if tt.seed != nil {
				st := seeded()
				tt.seed(st)
				store.Put(st)
			}
			if _, err := reg.Invoke(context.Background(), fromApp, tt.cmd, tt.args, command.Confirmed(true)); err != nil {
				t.Fatal(err)
			}
			st := store.Snapshot().State
			if got := strip(st, "p-left"); got != tt.want {
				t.Errorf("p-left: %s, want %s", got, tt.want)
			}
			if len(b.Requests()) == 0 {
				t.Error("the thread's own call was not made")
			}
			if tt.cmd == "thread.snooze" && tt.want == withB {
				ts := st.Threads[closedA]
				if ts == nil || !ts.Snoozed || ts.SnoozedTab == nil || ts.SnoozedTab.Pane != "p-left" || ts.SnoozedTab.Composer != "" {
					t.Errorf("the snooze's place is not remembered beside the next thread: %+v", ts)
				}
			}
		})
	}
}

// A snooze that fails after its layout part wakes the thread there again: its tab goes back
// beside the next thread.
func TestFailedSnoozeGivesTheTabBack(t *testing.T) {
	reg, store := lifecycle(t, failSnooze{&commandtest.Thread{}})
	if _, err := reg.Invoke(context.Background(), fromApp, "thread.snooze", map[string]string{"id": closedA, "until": "1h", "next": nextB}); err == nil {
		t.Fatal("the snooze did not fail")
	}
	st := store.Snapshot().State
	if got, want := strip(st, "p-left"), "thread:"+closedA+" thread:"+nextB+"* prs"; got != want {
		t.Errorf("p-left: %s, want %s", got, want)
	}
	if ts := st.Threads[closedA]; ts != nil && ts.Snoozed {
		t.Error("the layout still has A snoozed")
	}
}

// A bulk put-away with --next puts the thread whose tab has the focus away last: its place is
// the one the next thread takes, with the focus.
func TestBulkPutAwayFocusedLast(t *testing.T) {
	for _, cmd := range []string{"thread.archive", "thread.snooze", "thread.remove"} {
		t.Run(cmd, func(t *testing.T) {
			b := &commandtest.Thread{}
			reg, _ := lifecycle(t, b)
			args := map[string]string{"ids": closedA + ",s-cccc00000003", "next": nextB}
			if cmd == "thread.snooze" {
				args["save"] = "true"
			}
			if _, err := reg.Invoke(context.Background(), fromApp, cmd, args, command.Confirmed(true)); err != nil {
				t.Fatal(err)
			}
			var order []string
			for _, m := range b.Requests() {
				switch r := m.(type) {
				case *v1.ArchiveThreadRequest:
					order = append(order, r.GetId())
				case *v1.SnoozeThreadRequest:
					order = append(order, r.GetId())
				case *v1.RemoveThreadRequest:
					order = append(order, r.GetId())
				}
			}
			if want := []string{"s-cccc00000003", closedA}; !slices.Equal(order, want) {
				t.Errorf("order %v, want %v", order, want)
			}
		})
	}
}
