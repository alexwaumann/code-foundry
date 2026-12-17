package thread

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// settle is longer than the status debounce plus a runner round trip: a status that
// would change has by then.
const settle = 300 * time.Millisecond

// attendedEnv is an env whose presence is attended or not as the returned flag says.
func attendedEnv(t *testing.T, attended bool) (*env, *atomic.Bool) {
	t.Helper()
	att := &atomic.Bool{}
	att.Store(attended)
	return newEnv(t, func(o *Options) { o.Attended = att.Load }), att
}

// setAttended flips presence the way the daemon does: the value first, then the call.
func setAttended(e *env, att *atomic.Bool, v bool) {
	att.Store(v)
	e.m.AttendedChanged(v)
}

// openViewer opens a viewer on thread id (WatchItems) and returns what closes it; the
// test's end closes it too.
func openViewer(t *testing.T, e *env, id string) func() {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	if _, err := e.m.WatchItems(ctx, id); err != nil {
		t.Fatal(err)
	}
	return cancel
}

func isFinishedStatus(s Thread) bool {
	return s.Status == StatusNeedsAttention && s.StatusReason == "finished"
}

func isIdleStatus(s Thread) bool { return s.Status == StatusIdle && s.StatusReason == "at prompt" }

// The acknowledge rule against presence: a viewer acknowledges a finished turn only
// while presence is attended, and a rise to attended acknowledges the viewed threads.
func TestAttendedAcknowledge(t *testing.T) {
	t.Parallel()
	type step string
	const (
		watch      step = "watch"     // open a viewer
		unwatch    step = "unwatch"   // close it
		attend     step = "attend"    // presence becomes attended
		leave      step = "leave"     // presence stops being attended
		turnEnds   step = "turn ends" // wait for the first turn's result to be processed
		isFinished step = "finished"  // the status is (and stays) NeedsAttention "finished"
		isIdle     step = "idle"      // the status becomes Idle "at prompt"
		stop       step = "stop"      // close the thread: its runner detaches
		silent     step = "silent"    // presence becomes attended; the runner hears nothing (a lost signal)
		restart    step = "restart"   // the daemon restarts: running threads stop, status from the database
		archive    step = "archive"   // archive the thread
	)
	tests := []struct {
		name     string
		attended bool
		steps    []step
	}{
		{"attended, viewer during the turn: seen", true, []step{watch, turnEnds, isIdle}},
		{"away, viewer during the turn: finished", false, []step{watch, turnEnds, isFinished}},
		{"away, viewer during the turn, user returns: seen", false, []step{watch, turnEnds, isFinished, attend, isIdle}},
		{"away, no viewer, user returns: still finished", false, []step{turnEnds, isFinished, attend, isFinished}},
		{"away, viewer closed before the user returns: still finished", false, []step{watch, turnEnds, isFinished, unwatch, attend, isFinished}},
		{"finished unwatched, viewer opens while away: finished; user returns: seen", false, []step{turnEnds, isFinished, watch, isFinished, attend, isIdle}},
		{"finished unwatched, viewer opens while attended: seen", true, []step{turnEnds, isFinished, watch, isIdle}},
		{"attended viewer, user leaves before the turn ends: finished", true, []step{watch, leave, turnEnds, isFinished, attend, isIdle}},
		// With no runner the store acknowledges (seenStoppedLocked).
		{"stopped, no viewer: still finished", true, []step{turnEnds, isFinished, stop, isFinished}},
		{"stopped, viewer opens while attended: seen", true, []step{turnEnds, isFinished, stop, watch, isIdle}},
		{"stopped, viewer opens while attended: seen for good", true, []step{turnEnds, isFinished, stop, watch, isIdle, restart, isIdle}},
		{"stopped, viewer opens while away: finished; user returns: seen", false, []step{turnEnds, isFinished, stop, watch, isFinished, attend, isIdle}},
		{"stopped, no viewer, user returns: still finished", false, []step{turnEnds, isFinished, stop, attend, isFinished}},
		{"stopped, viewer closed before the user returns: still finished", false, []step{turnEnds, isFinished, stop, watch, unwatch, attend, isFinished}},
		{"daemon restart, viewer opens while attended: seen for good", true, []step{turnEnds, isFinished, restart, isFinished, watch, isIdle, restart, isIdle}},
		{"daemon restart, no viewer: still finished", true, []step{turnEnds, isFinished, restart, isFinished}},
		// The runner detaches with a viewer there while attended and never acknowledged.
		{"viewer, signal lost, runner detaches: seen", false, []step{watch, turnEnds, isFinished, silent, stop, isIdle}},
		{"viewer, signal lost, runner detaches: seen for good", false, []step{watch, turnEnds, isFinished, silent, stop, isIdle, restart, isIdle}},
		{"viewer, away, runner detaches: finished", false, []step{watch, turnEnds, isFinished, stop, isFinished}},
		{"viewer closed, signal lost, runner detaches: finished", false, []step{watch, turnEnds, isFinished, unwatch, silent, stop, isFinished}},
		// An archived thread keeps its status.
		{"viewer, signal lost, archive detaches the runner: finished", false, []step{watch, turnEnds, isFinished, silent, archive, isFinished}},
		{"archived, viewer opens while attended: finished", true, []step{turnEnds, isFinished, archive, watch, isFinished}},
		{"archived, viewer open, user returns: finished", false, []step{turnEnds, isFinished, archive, watch, attend, isFinished}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e, att := attendedEnv(t, tt.attended)
			cancel := func() {}
			s := e.create(CreateOptions{InitialPrompt: "a table please"})
			for _, st := range tt.steps {
				switch st {
				case watch:
					cancel = openViewer(t, e, s.ID)
				case unwatch:
					cancel()
					deadline := time.Now().Add(5 * time.Second)
					for e.m.viewerCount(s.ID) > 0 {
						if time.Now().After(deadline) {
							t.Fatal("the viewer never left")
						}
						time.Sleep(5 * time.Millisecond)
					}
				case attend:
					setAttended(e, att, true)
				case leave:
					setAttended(e, att, false)
				case stop:
					if err := e.m.Close(e.ctx(), s.ID); err != nil {
						t.Fatal(err)
					}
					e.waitFor(s.ID, "stopped", stopped)
				case silent:
					att.Store(true)
				case restart:
					e.restart(func(o *Options) { o.Attended = att.Load })
				case archive:
					if _, err := e.m.Archive(e.ctx(), s.ID, true); err != nil {
						t.Fatal(err)
					}
				case turnEnds:
					e.waitItems(s.ID, "turn end", hasTurnEnd)
					e.waitFor(s.ID, "the turn's end", func(s Thread) bool { return s.Status != StatusBusy && s.Status != StatusUnknown })
				case isFinished:
					e.waitFor(s.ID, "finished", isFinishedStatus)
					time.Sleep(settle)
					if got, _ := e.m.Get(e.ctx(), s.ID); !isFinishedStatus(got) {
						t.Fatalf("after %s: %s %q, want finished", st, got.Status, got.StatusReason)
					}
				case isIdle:
					e.waitFor(s.ID, "seen (idle)", isIdleStatus)
				}
			}
		})
	}
}

// The seen hook (until-seen flag notifications) follows the same rule: a viewer sees the
// thread only while presence is attended, and a rise to attended sees the viewed threads.
// An until-seen flag raised while Seen is true is seen at once; one raised before is seen
// when the hook next hears of the thread.
func TestAttendedUntilSeenFlags(t *testing.T) {
	t.Parallel()
	type step string
	const (
		watch   step = "watch"
		unwatch step = "unwatch"
		flag    step = "flag" // an until-seen flag is raised
		attend  step = "attend"
		leave   step = "leave"
	)
	tests := []struct {
		name     string
		attended bool
		steps    []step
		want     int // flags left
	}{
		{"attended viewer: a new flag is seen at once", true, []step{watch, flag}, 0},
		{"away viewer: a new flag stays", false, []step{watch, flag}, 1},
		{"away viewer, user returns: seen", false, []step{watch, flag, attend}, 0},
		{"flag, viewer opens while attended: seen", true, []step{flag, watch}, 0},
		{"flag, viewer opens while away: stays", false, []step{flag, watch}, 1},
		{"flag, viewer opens while away, user returns: seen", false, []step{flag, watch, attend}, 0},
		{"flag, no viewer, user returns: stays", false, []step{flag, attend}, 1},
		{"flag, viewer closed before the user returns: stays", false, []step{flag, watch, unwatch, attend}, 1},
		{"attended viewer, user leaves, flag: stays", true, []step{watch, leave, flag}, 1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e, att := attendedEnv(t, tt.attended)
			s := e.stopped("flagged")
			var mu sync.Mutex
			flags := 0
			e.m.AddSeenHook(func(id string) {
				mu.Lock()
				defer mu.Unlock()
				if id == s.ID {
					flags = 0
				}
			})
			cancel := func() {}
			for _, st := range tt.steps {
				switch st {
				case watch:
					cancel = openViewer(t, e, s.ID)
				case unwatch:
					cancel()
					deadline := time.Now().Add(5 * time.Second)
					for e.m.viewerCount(s.ID) > 0 {
						if time.Now().After(deadline) {
							t.Fatal("the viewer never left")
						}
						time.Sleep(5 * time.Millisecond)
					}
				case flag:
					if !seen(e.m, s.ID) {
						mu.Lock()
						flags = 1
						mu.Unlock()
					}
				case attend:
					setAttended(e, att, true)
				case leave:
					setAttended(e, att, false)
				}
			}
			mu.Lock()
			defer mu.Unlock()
			if flags != tt.want {
				t.Errorf("flags left %d, want %d", flags, tt.want)
			}
		})
	}
}
