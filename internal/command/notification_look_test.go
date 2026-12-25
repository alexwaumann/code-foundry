package command_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
	"github.com/alexwaumann/code-foundry/internal/store/notification"
	"github.com/alexwaumann/code-foundry/internal/store/notification/notificationtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// looks returns the notifications under thread id's look key, every state.
func looks(s *notificationtest.Store, id string) []notification.Notification {
	var out []notification.Notification
	for _, n := range s.List(true) {
		if n.Source == notification.SourceCommand && n.Key == notification.LookKey(id) {
			out = append(out, n)
		}
	}
	return out
}

// lookRegistry registers notification.* over s, with lay telling what is on screen.
func lookRegistry(t *testing.T, s *notificationtest.Store, lay layout.Store) *command.Registry {
	t.Helper()
	r := command.NewRegistry()
	if err := command.RegisterNotification(r, command.NotificationDeps{Store: s, Now: s.Clock.Now, Layout: lay}); err != nil {
		t.Fatal(err)
	}
	return r
}

// lookArgs are the args of a post about thread id with args, as a thread's skill writes it:
// warning and time-sensitive by themselves.
func lookArgs(id string, args map[string]string) map[string]string {
	out := map[string]string{"thread": id}
	for k, v := range args {
		out[k] = v
	}
	return out
}

// A post about a thread without a key is one notification per thread, naming the thread; a
// second post replaces the first in place; withdraw takes it back.
func TestThreadLookOnePerThread(t *testing.T) {
	ctx := context.Background()
	s := notificationtest.New(t, notificationtest.Options{Threads: []string{"s-1", "s-2"}})
	r := lookRegistry(t, s, nil)
	look := func(id string, args map[string]string) command.Result {
		t.Helper()
		res, err := r.Invoke(ctx, command.Context{}, "notification.post", lookArgs(id, args))
		if err != nil {
			t.Fatal(err)
		}
		return res
	}

	res := look("s-1", map[string]string{"title": "Review the plan", "body": "Before the workers start"})
	v := res.JSON.(pageapi.NotificationPosted)
	if v.Notification == nil || v.Outcome != pageapi.NotificationPostOutcome(notification.OutcomePosted) || !strings.HasPrefix(res.Message, "asked the user to look") {
		t.Fatalf("first post = %+v, %q", v, res.Message)
	}
	got := looks(s, "s-1")
	if len(got) != 1 {
		t.Fatalf("look notifications = %d, want 1", len(got))
	}
	first := got[0]
	if first.Level != notification.LevelWarning || !first.TimeSensitive || first.ThreadID != "s-1" ||
		first.Title != "Review the plan" || first.Body != "Before the workers start" || first.Status() != notification.StatusShown {
		t.Fatalf("notification = %+v", first)
	}

	s.Clock.Advance(time.Minute)
	res = look("s-1", map[string]string{"title": "Pick a name"})
	if v := res.JSON.(pageapi.NotificationPosted); v.Outcome != pageapi.NotificationPostOutcome(notification.OutcomeUpdated) {
		t.Fatalf("second post outcome = %q (%s)", v.Outcome, res.Message)
	}
	got = looks(s, "s-1")
	if len(got) != 1 || got[0].ID != first.ID || got[0].Title != "Pick a name" || got[0].Body != "" ||
		!got[0].UpdatedAt.After(first.UpdatedAt) || got[0].Status() != notification.StatusShown {
		t.Fatalf("after the second post: %+v", got)
	}
	if n := len(s.Snapshot().Notifications); n != 1 {
		t.Fatalf("bell holds %d, want 1", n)
	}
	// The same words again change nothing.
	if res := look("s-1", map[string]string{"title": "Pick a name"}); res.JSON.(pageapi.NotificationPosted).Outcome != pageapi.NotificationPostOutcome(notification.OutcomeUnchanged) {
		t.Fatalf("same words: %s", res.Message)
	}

	// Another thread has its own.
	look("s-2", map[string]string{"title": "Look"})
	if n := len(s.Snapshot().Notifications); n != 2 {
		t.Fatalf("bell holds %d, want 2", n)
	}

	if _, err := r.Invoke(ctx, command.Context{}, "notification.withdraw", map[string]string{"key": notification.LookKey("s-1")}); err != nil {
		t.Fatal(err)
	}
	if got := looks(s, "s-1"); len(got) != 1 || got[0].State != notification.StateWithdrawn {
		t.Fatalf("after withdraw: %+v", got)
	}
	// Asking again after a withdrawal shows it again, as the same notification.
	look("s-1", map[string]string{"title": "Pick a name"})
	if got := looks(s, "s-1"); len(got) != 1 || got[0].ID != first.ID || got[0].Status() != notification.StatusShown {
		t.Fatalf("asked again: %+v", got)
	}
	// A key of its own is no request to look.
	res = look("s-1", map[string]string{"title": "Build failed", "key": "ci"})
	if !strings.HasPrefix(res.Message, "posted notification") || len(looks(s, "s-1")) != 1 {
		t.Fatalf("with a key: %q", res.Message)
	}

	if _, err := r.Invoke(ctx, command.Context{}, "notification.post", lookArgs("s-1", nil)); !errors.Is(err, command.ErrInvalidArgs) {
		t.Errorf("no title: err = %v, want invalid args", err)
	}
}

// Nothing is posted while the thread's own tab is open in the space the user's window
// shows; anything else posts, unknown included.
func TestThreadLookOnScreen(t *testing.T) {
	ctx := context.Background()
	s := notificationtest.New(t, notificationtest.Options{Threads: []string{"s-1"}})
	lay := layouttest.New(nil)
	r := lookRegistry(t, s, lay)
	apply := func(op core.Op) {
		t.Helper()
		if _, err := lay.Apply(ctx, op, layout.ApplyOptions{}); err != nil {
			t.Fatal(err)
		}
	}
	look := func() pageapi.NotificationPosted {
		t.Helper()
		if n, ok := s.Active(notification.SourceCommand, notification.LookKey("s-1")); ok {
			if _, err := s.Withdraw(ctx, n.Source, n.Key); err != nil {
				t.Fatal(err)
			}
		}
		res, err := r.Invoke(ctx, command.Context{}, "notification.post", lookArgs("s-1", map[string]string{"title": "Look"}))
		if err != nil {
			t.Fatal(err)
		}
		return res.JSON.(pageapi.NotificationPosted)
	}

	apply(&core.OpenThread{Thread: "s-1"})
	if v := look(); v.Notification != nil || v.Reason != "on-screen" {
		t.Fatalf("tab in the current space: %+v, want not posted", v)
	}
	if _, ok := s.Active(notification.SourceCommand, notification.LookKey("s-1")); ok {
		t.Fatal("a request is active while the thread is on screen")
	}
	apply(&core.NewSpace{Name: "Other", Switch: true})
	if v := look(); v.Notification == nil {
		t.Fatalf("tab in another space: %+v, want posted", v)
	}
	apply(&core.SwitchSpace{Space: "sp-main"})
	if v := look(); v.Notification != nil {
		t.Fatalf("back in its space: %+v, want not posted", v)
	}
	apply(&core.CloseThread{Thread: "s-1"})
	if v := look(); v.Notification == nil {
		t.Fatalf("no tab: %+v, want posted", v)
	}
}

func TestThreadOnScreen(t *testing.T) {
	st := func(current string, tabs map[string][]string) *core.State {
		s := &core.State{V: core.Version, CurrentSpace: current, DefaultSpace: "sp-a"}
		for _, sp := range []string{"sp-a", "sp-b"} {
			space := &core.Space{ID: sp, Name: sp}
			if ids := tabs[sp]; len(ids) > 0 {
				p := &core.Node{T: core.NodePane, ID: "p-" + sp}
				for _, id := range ids {
					p.Tabs = append(p.Tabs, &core.Tab{ID: "t-" + id, Kind: "thread", Thread: id, Key: "thread:" + id})
				}
				p.Active = p.Tabs[0].ID
				space.Root, space.Focus = p, p.ID
			}
			s.Spaces = append(s.Spaces, space)
		}
		return s
	}
	diff := func(current string) *core.State {
		s := st(current, nil)
		p := &core.Node{T: core.NodePane, ID: "p-d", Tabs: []*core.Tab{{ID: "t-d", Kind: "diff", Thread: "s-1", Key: "diff:s-1"}}, Active: "t-d"}
		s.Spaces[0].Root, s.Spaces[0].Focus = p, p.ID
		return s
	}
	tests := []struct {
		name string
		snap *layout.Snapshot
		on   bool
	}{
		{"no layout", nil, false},
		{"its tab in the current space", &layout.Snapshot{State: st("sp-a", map[string][]string{"sp-a": {"s-2", "s-1"}})}, true},
		{"its tab in another space", &layout.Snapshot{State: st("sp-b", map[string][]string{"sp-a": {"s-1"}})}, false},
		{"no tab", &layout.Snapshot{State: st("sp-a", map[string][]string{"sp-a": {"s-2"}})}, false},
		{"only a linked tab", &layout.Snapshot{State: diff("sp-a")}, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if on := command.ThreadOnScreen(tt.snap, "s-1"); on != tt.on {
				t.Fatalf("ThreadOnScreen = %v, want %v", on, tt.on)
			}
		})
	}
}
