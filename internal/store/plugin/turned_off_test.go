package plugin_test

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// turnedOff records Options.TurnedOff: the plugins whose views went back to the built-in.
type turnedOff struct {
	mu    sync.Mutex
	names []string
}

func (r *turnedOff) hook(_ context.Context, name string) ([]string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.names = append(r.names, name)
	return []string{"File viewer"}, nil
}

func (r *turnedOff) got() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.names)
}

func turnedOffEnv(t *testing.T, mode string, mod func(*plugin.Options)) (*env, *turnedOff, string) {
	t.Helper()
	rec := &turnedOff{}
	e := newEnv(t, func(o *plugin.Options) {
		o.TurnedOff = rec.hook
		if mod != nil {
			mod(o)
		}
	})
	pkg := e.install(e.opts.Dir, "hello", mode, testManifest("hello"))
	m := e.start()
	if _, err := m.Enable(t.Context(), "hello", true); err != nil {
		t.Fatal(err)
	}
	return e, rec, pkg
}

// The two ways the user ends a plugin: turning it off, and removing it.
func TestTurnedOffPutsItsViewsBack(t *testing.T) {
	for name, end := range map[string]func(context.Context, *plugin.Manager) error{
		"turned off": func(ctx context.Context, m *plugin.Manager) error { _, err := m.Disable(ctx, "hello"); return err },
		"uninstalled": func(ctx context.Context, m *plugin.Manager) error {
			_, err := m.Uninstall(ctx, "hello", false)
			return err
		},
		"uninstalled with purge": func(ctx context.Context, m *plugin.Manager) error {
			_, err := m.Uninstall(ctx, "hello", true)
			return err
		},
	} {
		t.Run(name, func(t *testing.T) {
			e, rec, _ := turnedOffEnv(t, "ok", nil)
			e.waitState("hello", plugin.StateRunning)
			if err := end(t.Context(), e.m); err != nil {
				t.Fatal(err)
			}
			if got := rec.got(); !slices.Equal(got, []string{"hello"}) {
				t.Fatalf("TurnedOff for %q, want once for hello", got)
			}
			if name == "turned off" && !strings.Contains(e.logText("hello"), "back on the built-in: File viewer") {
				t.Errorf("log:\n%s", e.logText("hello"))
			}
		})
	}
}

// What is no act of the user's turning a plugin off keeps the views chosen for it: the built-in
// only stands in meanwhile.
func TestNoTurningOffKeepsItsViews(t *testing.T) {
	t.Run("it crashes until it fails", func(t *testing.T) {
		e, rec, _ := turnedOffEnv(t, "crash", func(o *plugin.Options) { o.CrashLimit = 2 })
		e.waitState("hello", plugin.StateFailed)
		if got := rec.got(); len(got) > 0 {
			t.Fatalf("TurnedOff for %q", got)
		}
	})
	t.Run("restart, reload and a daemon that starts again", func(t *testing.T) {
		e, rec, _ := turnedOffEnv(t, "ok", nil)
		e.waitState("hello", plugin.StateRunning)
		if _, err := e.m.Restart(t.Context(), "hello"); err != nil {
			t.Fatal(err)
		}
		if err := e.m.Reload(t.Context()); err != nil {
			t.Fatal(err)
		}
		if err := e.m.Close(); err != nil {
			t.Fatal(err)
		}
		e.start()
		e.waitState("hello", plugin.StateRunning)
		if got := rec.got(); len(got) > 0 {
			t.Fatalf("TurnedOff for %q", got)
		}
	})
	t.Run("its folder is gone for a moment", func(t *testing.T) {
		e, rec, pkg := turnedOffEnv(t, "ok", nil)
		e.waitState("hello", plugin.StateRunning)
		away := filepath.Join(e.root, "away")
		if err := os.Rename(pkg, away); err != nil {
			t.Fatal(err)
		}
		if err := e.m.Reload(t.Context()); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(away, pkg); err != nil {
			t.Fatal(err)
		}
		if err := e.m.Reload(t.Context()); err != nil {
			t.Fatal(err)
		}
		e.waitState("hello", plugin.StateRunning)
		if got := rec.got(); len(got) > 0 {
			t.Fatalf("TurnedOff for %q", got)
		}
	})
}

// An update, and an install of another version over the installed one, replace the package
// without going through Uninstall.
func TestUpdateAndReinstallKeepItsViews(t *testing.T) {
	rec := &turnedOff{}
	g := newRegRig(t)
	g.opts.TurnedOff = rec.hook
	ctx := t.Context()
	g.publish(g.build("hello", "0.1.0"))
	m := g.start()
	if _, err := m.Install(ctx, plugin.InstallRequest{Ref: "hello"}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Enable(ctx, "hello", true); err != nil {
		t.Fatal(err)
	}
	g.waitState("hello", plugin.StateRunning)

	g.publish(g.build("hello", "0.1.1"))
	if ups, err := m.Update(ctx, "hello", false, true); err != nil || len(ups) != 1 || !ups[0].Updated {
		t.Fatalf("update = %+v, %v", ups, err)
	}
	g.wait("hello", "0.1.1 running", func(p plugin.Plugin) bool { return p.Manifest.Version == "0.1.1" && p.State == plugin.StateRunning })

	g.publish(g.build("hello", "0.1.2"))
	if res, err := m.Install(ctx, plugin.InstallRequest{Ref: "hello", Refresh: true}); err != nil || !res.Changed || res.Version != "0.1.2" {
		t.Fatalf("install over it = %v, %v", res.Version, err)
	}
	g.wait("hello", "0.1.2", func(p plugin.Plugin) bool { return p.Manifest.Version == "0.1.2" })
	if res, err := m.Install(ctx, plugin.InstallRequest{Ref: "hello", Force: true}); err != nil || !res.Changed {
		t.Fatalf("the same version again = %v %v, %v", res.Version, res.Changed, err)
	}
	if got := rec.got(); len(got) > 0 {
		t.Fatalf("TurnedOff for %q", got)
	}
}
