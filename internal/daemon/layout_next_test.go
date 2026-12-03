package daemon

import (
	"slices"
	"testing"

	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// A put-away from the app with a next thread does its layout part first
// (internal/command/commands_thread_next.go); the glue's own op, run when the thread store
// reports the put-away, then changes nothing more: no composer replaces the next thread, and
// the wake puts the snoozed thread's tab back beside it (docs/notes/next-thread-after-close.md).
func TestLayoutGlueAfterANextThread(t *testing.T) {
	t.Run("snooze", func(t *testing.T) {
		e := newGlueEnv(t, []thread.Thread{th("th-a"), th("th-b")}, nil)
		a := e.apply(&core.OpenThread{Thread: "th-a", Focus: true}).Result
		e.apply(&core.SnoozeThread{Thread: "th-a", Next: "th-b"})
		want := []string{a.Pane + ":thread/th-b/"}
		e.publish(thread.Updated{Thread: snoozedTh("th-a")})
		settle()
		st := e.state()
		if got := tabsByPane(st.Space(st.CurrentSpace)); !slices.Equal(got, want) {
			t.Fatalf("tabs after the snooze's event %v, want %v", got, want)
		}
		e.publish(thread.Updated{Thread: th("th-a")})
		e.woken("th-a")
		e.eventually("th-a's tab back", func() bool { return threadOpen(e.state(), "th-a") })
		st = e.state()
		if got := tabsByPane(st.Space(st.CurrentSpace)); !slices.Equal(got, []string{a.Pane + ":thread/th-a/", a.Pane + ":thread/th-b/"}) {
			t.Errorf("tabs after the wake %v, want th-a back beside th-b", got)
		}
	})
	t.Run("archive", func(t *testing.T) {
		e := newGlueEnv(t, []thread.Thread{th("th-a"), th("th-b")}, nil)
		a := e.apply(&core.OpenThread{Thread: "th-a", Focus: true}).Result
		e.apply(&core.CloseThread{Thread: "th-a", Next: "th-b", NextOnly: true})
		e.goings(e.ctx, "th-a", thread.ShellsArchived)
		e.eventually("th-a forgotten", func() bool { return e.state().Threads["th-a"] == nil })
		settle()
		st := e.state()
		if got, want := tabsByPane(st.Space(st.CurrentSpace)), []string{a.Pane + ":thread/th-b/"}; !slices.Equal(got, want) {
			t.Errorf("tabs after the archive %v, want %v", got, want)
		}
		if sp := st.Space(st.CurrentSpace); sp.Focus != a.Pane {
			t.Errorf("focus %s, want th-b's pane %s", sp.Focus, a.Pane)
		}
	})
}
