package plugin

import (
	"io"
	"log/slog"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// noThreads is a FactSource that knows every project and no thread.
type noThreads struct{ FactSource }

func (noThreads) Thread(string) (ThreadFacts, bool)      { return ThreadFacts{}, false }
func (noThreads) Project(id string) (ProjectFacts, bool) { return ProjectFacts{ID: id}, true }
func (noThreads) Workspace(id string) (WorkspaceFacts, bool) {
	return WorkspaceFacts{ID: id}, true
}

// The hub makes up for events its queue dropped, whatever they were: a removed plugin's
// instances show that, and open ones are rechecked.
func TestSurfaceHubRecoversDroppedEvents(t *testing.T) {
	const queue = 4
	for _, tt := range []struct {
		name string
		// filler is in the queue when dropped comes.
		filler, dropped Event
		// installed: the instance's plugin is there and runs.
		installed bool
		phase     SurfacePhase
		closedFor pluginsdk.CloseReason
	}{
		{name: "removed", filler: RegistryChanged{}, dropped: Removed{Name: "p"}, phase: PhasePluginDown},
		{name: "availability", filler: RegistryChanged{}, dropped: AvailabilityChanged{Epoch: 1}, installed: true,
			phase: PhaseFailed, closedFor: pluginsdk.CloseContextGone},
	} {
		t.Run(tt.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				m := &Manager{log: slog.New(slog.DiscardHandler), entries: map[string]*entry{},
					opts: Options{Bus: bus.New(), Now: time.Now, Facts: noThreads{}}}
				h := newSurfaceHub(m)
				m.surf = h
				in := &instance{h: h, key: "p/s/thread:gone", plugin: "p", surfaceID: "s", scope: "thread:gone",
					uctx: command.Context{ActiveThreadID: "gone"}, watchers: map[*watcher]struct{}{{wake: make(chan struct{}, 1)}: {}},
					state: SurfaceState{Phase: PhaseLive}}
				h.inst[in.key] = in
				snap := &Snapshot{}
				if tt.installed {
					// Running, and the instance open in it.
					r, w := io.Pipe()
					conn := hostkit.NewConn(r, io.Discard, hostkit.ConnOptions{})
					defer w.Close()
					logs := newLogBuffer(t.TempDir()+"/p.log", 1<<20, 10, time.Now)
					defer logs.close()
					m.entries["p"] = &entry{name: "p", state: StateRunning, actor: &actor{m: m, name: "p", conn: conn}, logs: logs}
					in.openConn = conn
					snap.Plugins = []Plugin{{Name: "p", State: StateRunning, Manifest: pluginsdk.Manifest{Surfaces: []pluginsdk.SurfaceSpec{{ID: "s"}}}}}
				}
				m.snap.Store(snap)

				sub := bus.Subscribe[Event](m.opts.Bus, queue)
				for range queue {
					bus.Publish(m.opts.Bus, tt.filler)
				}
				if bus.Publish(m.opts.Bus, tt.dropped) != 0 {
					t.Fatal("the event was not dropped")
				}
				go h.run(sub)
				defer h.close()
				time.Sleep(2 * recheckDelay)
				synctest.Wait()

				in.mu.Lock()
				defer in.mu.Unlock()
				if in.state.Phase != tt.phase || in.closedFor != tt.closedFor {
					t.Errorf("the instance is %s, closed for %q; want %s, %q", in.state.Phase, in.closedFor, tt.phase, tt.closedFor)
				}
			})
		})
	}
}
