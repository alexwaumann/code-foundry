package plugin

import (
	"log/slog"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pack"
)

// pageHub is a starting plugin p with a page that a window has asked for, its package pkg
// not yet on the plugin, and no process or hub loop behind any of it.
func pageHub(t *testing.T) (m *Manager, e *entry, in *instance, pkg *frontendPackage) {
	t.Helper()
	m = &Manager{log: slog.New(slog.DiscardHandler), entries: map[string]*entry{}, opts: Options{Bus: bus.New(), Now: time.Now}}
	m.surf = newSurfaceHub(m)
	spec := pluginsdk.SurfaceSpec{ID: "s", Title: "S", Scope: pluginsdk.ScopeGlobal, Entry: "ui/index.html"}
	manifest := pluginsdk.Manifest{Name: "p", Version: "1.0.0", Surfaces: []pluginsdk.SurfaceSpec{spec}}
	pkg = &frontendPackage{pageSession: "run", manifest: manifest, files: map[string]pack.Asset{}, stop: make(chan struct{})}
	logs := newLogBuffer(t.TempDir()+"/p.log", 1<<20, 100, time.Now)
	t.Cleanup(logs.close)
	e = &entry{name: "p", state: StateStarting, manifest: manifest, actor: &actor{m: m, name: "p"}, logs: logs}
	m.entries["p"] = e
	in = &instance{h: m.surf, key: "p/s/global", plugin: "p", surfaceID: "s", scope: "global", watchers: map[*watcher]struct{}{{wake: make(chan struct{}, 1)}: {}},
		logs: map[string]*logBuf{}, index: map[uint64]*actionIndex{}, state: SurfaceState{Phase: PhaseOpening}}
	m.surf.inst[in.key] = in
	return m, e, in, pkg
}

// A page opened while the hub's loop still follows the plugin's start stays open, at the
// version its first calls name. The loop is held where it has picked the instance and has
// not brought it in line yet, until the plugin runs and the page is open.
func TestPageOpenedWhilePluginStartsStays(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		m, e, in, pkg := pageHub(t)
		h := m.surf
		held, release := make(chan struct{}), make(chan struct{})
		h.settling = func() { close(held); <-release }
		go h.run(bus.Subscribe[Event](m.opts.Bus, 4))
		defer h.close()
		bus.Publish[Event](m.opts.Bus, Changed{Plugin: Plugin{Name: "p", State: StateStarting}})
		<-held
		m.mu.Lock()
		e.state, e.actor.frontend = StateRunning, pkg
		m.mu.Unlock()
		h.activate(in)
		page := in.frontend
		if page == nil {
			t.Fatal("the page did not open")
		}
		close(release)
		synctest.Wait()

		in.mu.Lock()
		defer in.mu.Unlock()
		if in.frontend != page || in.version != 1 || in.state.Phase != PhaseLive {
			t.Errorf("version %d, %s, same page %v; want the page opened first, version 1, live", in.version, in.state.Phase, in.frontend == page)
		}
	})
}
