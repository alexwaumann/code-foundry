package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/sidebar"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// openWindows is the windows sidebar.Orders chooses among, the first in front.
type openWindows []string

func (w openWindows) Front() []string { return w }

type nextFixture struct {
	reg    *command.Registry
	store  *layouttest.Fake
	orders *sidebar.Orders
	emit   *commandtest.Emitter
}

func newNextFixture(t *testing.T, th *commandtest.Thread) nextFixture {
	t.Helper()
	f := nextFixture{reg: newRegistry(), store: layouttest.New(nil), orders: sidebar.New(openWindows{"w1"}), emit: &commandtest.Emitter{}}
	if err := command.RegisterThreadNext(f.reg, command.ThreadNextDeps{Orders: f.orders, Layout: f.store, Thread: th, Emitter: f.emit}); err != nil {
		t.Fatal(err)
	}
	f.store.Put(seeded())
	return f
}

func (f nextFixture) next(t *testing.T, uctx command.Context, args map[string]string) (pageapi.NextThread, error) {
	t.Helper()
	res, err := f.reg.Invoke(context.Background(), uctx, "thread.next", args)
	if err != nil {
		return pageapi.NextThread{}, err
	}
	var out pageapi.NextThread
	b, _ := json.Marshal(res.JSON)
	_ = json.Unmarshal(b, &out)
	return out, nil
}

var fromWindow = command.Context{Window: true, ActiveView: "thread"}

// Three presses before the window reports again go three threads on: where the user is comes
// from the layout, which each press moved. The answer names the thread, and the layout has it
// focused.
func TestThreadNextGoesOnFromTheLayout(t *testing.T) {
	f := newNextFixture(t, &commandtest.Thread{})
	if err := f.orders.Publish("w1", sidebar.Report{List: []string{"s-aaaa00000001", "s-bbbb00000002", "s-cccc00000003"}}); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"s-bbbb00000002", "s-cccc00000003", "s-aaaa00000001"} {
		got, err := f.next(t, fromWindow, map[string]string{"window": "w1"})
		if err != nil {
			t.Fatal(err)
		}
		if got.Thread != want || got.Revision == 0 {
			t.Errorf("went to %+v, want %s with a revision", got, want)
		}
		if focused := core.FocusedThread(f.store.Snapshot().State); focused != want {
			t.Errorf("the layout focuses %s, want %s", focused, want)
		}
	}
	back, err := f.next(t, fromWindow, map[string]string{"back": "true"})
	if err != nil || back.Thread != "s-cccc00000003" {
		t.Errorf("back: %+v, %v; want s-cccc00000003", back, err)
	}
}

// A child the user has open goes on from its creator's row; a creator that is gone leaves the
// child in the sidebar itself.
func TestThreadNextFromAChild(t *testing.T) {
	th := &commandtest.Thread{
		Others: []*v1.Thread{
			{Id: "s-aaaa00000001", CreatedBy: "s-lead00000009"},
			{Id: "s-orph00000004", CreatedBy: "s-gone00000005"},
		},
		GetErrs: map[string]error{"s-gone00000005": connect.NewError(connect.CodeNotFound, nil)},
	}
	f := newNextFixture(t, th)
	if err := f.orders.Publish("w1", sidebar.Report{List: []string{"s-lead00000009", "s-bbbb00000002", "s-orph00000004"}}); err != nil {
		t.Fatal(err)
	}
	got, err := f.next(t, fromWindow, nil)
	if err != nil || got.Thread != "s-bbbb00000002" {
		t.Errorf("from the child: %+v, %v; want the row after its lead's", got, err)
	}
	if got, err = f.next(t, fromWindow, nil); err != nil || got.Thread != "s-orph00000004" {
		t.Errorf("next: %+v, %v", got, err)
	}
	if got, err = f.next(t, fromWindow, nil); err != nil || got.Thread != "s-lead00000009" {
		t.Errorf("from the orphan, its own row: %+v, %v", got, err)
	}
}

// Waiting opens a popup and leaves the focus; the window hears it with a seq.
func TestThreadNextWaitingOpensAPopup(t *testing.T) {
	f := newNextFixture(t, &commandtest.Thread{})
	if err := f.orders.Publish("w1", sidebar.Report{Waiting: []string{"s-wait00000006"}}); err != nil {
		t.Fatal(err)
	}
	got, err := f.next(t, fromWindow, map[string]string{"among": "waiting"})
	if err != nil || got.Thread != "s-wait00000006" || !got.Popup {
		t.Fatalf("%+v, %v", got, err)
	}
	if focused := core.FocusedThread(f.store.Snapshot().State); focused != "s-aaaa00000001" {
		t.Errorf("the focus moved to %s", focused)
	}
	sent := f.emit.Intents()
	if len(sent) != 1 {
		t.Fatalf("intents %v, want one", sent)
	}
	sv := sent[0].GetShowView()
	if sv.GetName() != command.ViewNeedsPopup || sv.GetParams()["thread"] != "s-wait00000006" || sv.GetParams()["seq"] != "1" {
		t.Errorf("intent %v", sv)
	}
	if _, ok := sv.GetParams()["dismissed"]; ok {
		t.Errorf("a press without dismissed sent %v", sv.GetParams())
	}
	// The window's own press says how many popups the user had closed; it goes back with the
	// popup, so that one closed since keeps it shut there.
	if _, err := f.next(t, fromWindow, map[string]string{"among": "waiting", "dismissed": "3"}); err != nil {
		t.Fatal(err)
	}
	if sent := f.emit.Intents(); len(sent) != 2 || sent[1].GetShowView().GetParams()["dismissed"] != "3" || sent[1].GetShowView().GetParams()["seq"] != "2" {
		t.Errorf("intents %v, want the second with dismissed 3 and seq 2", sent)
	}
}

// With no window it refuses; a thread is held to the rules on the user's focus; back goes with
// the list alone.
func TestThreadNextRefuses(t *testing.T) {
	f := newNextFixture(t, &commandtest.Thread{})
	if _, err := f.next(t, fromWindow, nil); !errors.Is(err, command.ErrUnavailable) {
		t.Errorf("no report: %v, want a refusal that may pass, until a window opens", err)
	}
	if err := f.orders.Publish("w1", sidebar.Report{List: []string{"s-bbbb00000002"}}); err != nil {
		t.Fatal(err)
	}
	agent := command.Context{Agent: true, Thread: "s-x0000000001"}
	if _, err := f.next(t, agent, nil); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("from a thread without --focus: %v, want FailedPrecondition", err)
	}
	if got, err := f.next(t, agent, map[string]string{"focus": "true"}); err != nil || got.Thread != "s-bbbb00000002" {
		t.Errorf("from a thread with --focus: %+v, %v", got, err)
	}
	if _, err := f.next(t, fromWindow, map[string]string{"among": "done", "back": "true"}); err == nil {
		t.Errorf("done --back: %v", err)
	}
}
