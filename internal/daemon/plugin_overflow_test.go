package daemon

import (
	"context"
	"log/slog"
	"slices"
	"testing"
	"testing/synctest"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// gatedPlugins is what each plugin glue calls. A call records its name, then blocks until
// the test finishes it.
type gatedPlugins struct {
	calls []string
	gate  chan struct{}
}

func (g *gatedPlugins) call(name string) {
	g.calls = append(g.calls, name)
	<-g.gate
}

func (g *gatedPlugins) InvalidatePullRequestChecks(string, int, string) { g.call("one") }
func (g *gatedPlugins) InvalidateAllPullRequestChecks()                 { g.call("all") }
func (g *gatedPlugins) ContextsChanged()                                { g.call("all") }
func (g *gatedPlugins) CheckSpawnExtras(context.Context)                { g.call("all") }
func (g *gatedPlugins) Snapshot() *plugin.Snapshot                      { g.call("all"); return &plugin.Snapshot{} }

// A plugin glue whose queue dropped events acts once for all of them, even when every
// event left in the queue is one it ignores.
func TestPluginGlueRecoversDroppedEvents(t *testing.T) {
	ctx := context.Background()
	prChanged := func(k gh.ChangeKind) func(*bus.Bus) int {
		return func(b *bus.Bus) int {
			return bus.Publish(b, gh.PullRequestChanged{Slug: "o/r", Number: 1, Changes: []gh.Change{{Kind: k}}})
		}
	}
	prDetail := func(unchanged bool) func(*bus.Bus) int {
		return func(b *bus.Bus) int {
			return bus.Publish(b, gh.PullRequestDetailUpdated{Slug: "o/r", Number: 1, Unchanged: unchanged})
		}
	}
	projectEvent := func(ev project.Event) func(*bus.Bus) int {
		return func(b *bus.Bus) int { return bus.Publish(b, ev) }
	}
	pluginEvent := func(ev plugin.Event) func(*bus.Bus) int {
		return func(b *bus.Bus) int { return bus.Publish(b, ev) }
	}
	checks := func(b *bus.Bus, g *gatedPlugins) func() { return startPluginChecks(ctx, b, g) }
	for _, tt := range []struct {
		name  string
		queue int
		start func(*bus.Bus, *gatedPlugins) (stop func())
		// matters publishes an event the glue acts on, ignored one it does not.
		matters, ignored func(*bus.Bus) int
		first            string // the call for one event
	}{
		{"checks, pull request changed", 512, checks, prChanged(gh.ChangeChecks), prChanged(gh.ChangeTitle), "one"},
		{"checks, detail updated", 64, checks, prDetail(false), prDetail(true), "one"},
		{"contexts, projects", 256, func(b *bus.Bus, g *gatedPlugins) func() { return startPluginContexts(ctx, b, g) },
			projectEvent(project.ProjectRemoved{ID: "p"}), projectEvent(project.WorktreeUpdated{}), "all"},
		{"environment", 256, func(b *bus.Bus, g *gatedPlugins) func() { return startPluginEnvWatch(ctx, b, g) },
			pluginEvent(plugin.EnvironmentChanged{Plugin: "p"}), pluginEvent(plugin.AvailabilityChanged{}), "all"},
		{"health", 256, func(b *bus.Bus, g *gatedPlugins) func() {
			return startPluginHealth(ctx, slog.New(slog.DiscardHandler), b, &callOrder{}, g.Snapshot, nil)
		}, pluginEvent(plugin.Removed{Name: "p"}), pluginEvent(plugin.AvailabilityChanged{}), "all"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				b, g := bus.New(), &gatedPlugins{gate: make(chan struct{})}
				stop := tt.start(b, g)
				defer stop()
				defer close(g.gate) // first: a call in flight ends
				synctest.Wait()
				want := []string{tt.first}
				check := func(when string) {
					t.Helper()
					synctest.Wait()
					if !slices.Equal(g.calls, want) {
						t.Fatalf("%s: calls %v, want %v", when, g.calls, want)
					}
				}
				fill := func() {
					t.Helper()
					for range tt.queue {
						if tt.ignored(b) != 1 {
							t.Fatal("the queue was not empty")
						}
					}
				}
				if len(g.calls) == 0 { // health calls once as it starts
					tt.matters(b)
				}
				check("an event")

				fill()
				if tt.matters(b) != 0 {
					t.Fatal("the event was not dropped")
				}
				g.gate <- struct{}{}
				want = append(want, "all")
				check("after the drop")

				// A storm during the recovery makes one more, and that one emptied the queue.
				for range 5 * tt.queue {
					tt.ignored(b)
				}
				g.gate <- struct{}{}
				want = append(want, "all")
				check("after the storm")
				fill()
				g.gate <- struct{}{}
				check("a full queue that dropped nothing")
			})
		})
	}
}
