package plugin_test

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// envPlugin is the helper plugin that sets a session environment: in Init it pushes
// CF_HELLO=1 (pushenv; slowenv after 300 ms; quietenv never).
func envPlugin(mode string) pluginsdk.Plugin {
	return pluginsdk.Plugin{
		Init: func(ctx context.Context, h *pluginsdk.Host) error {
			switch mode {
			case "slowenv":
				time.Sleep(300 * time.Millisecond)
				fallthrough
			case "pushenv":
				_, err := h.SetEnvironment(ctx, pluginsdk.Environment{Env: map[string]string{"CF_HELLO": "1", "PATH": "/evil"}})
				return err
			}
			return nil
		},
	}
}

func hooksManifest(name string) pluginsdk.Manifest {
	return pluginsdk.Manifest{
		Name: name, DisplayName: "Hooks " + name, Version: "0.1.0", Protocol: pluginsdk.ProtocolVersion, Exec: []string{"bin/plugin"},
		SessionEnv: true,
	}
}

func (e *env) eventually(what string, cond func() bool) {
	e.t.Helper()
	lookUntil(e.t, what, cond)
}

// lookUntil looks for cond every 10 ms until it holds, for what nothing announces. It has no
// limit of its own: the test's end (go test's -timeout) is the guard for a hang, and after
// each minute it says on stderr what it still waits for (docs/notes/slow-suite.md).
func lookUntil(t *testing.T, what string, cond func() bool) {
	t.Helper()
	said := time.Now()
	for !cond() {
		if time.Since(said) > time.Minute {
			said = time.Now()
			fmt.Fprintf(os.Stderr, "%s: still waiting for %s\n", t.Name(), what)
		}
		select {
		case <-time.After(10 * time.Millisecond):
		case <-t.Context().Done():
			t.Fatalf("the test ended waiting for %s", what)
		}
	}
}

func (e *env) envKeys(name string) string {
	e.t.Helper()
	envs, err := e.m.Environments(name)
	if err != nil {
		e.t.Fatal(err)
	}
	var out []string
	for _, en := range envs {
		for k, v := range en.Env {
			out = append(out, k+"="+v)
		}
	}
	slices.Sort(out)
	return strings.Join(out, ",")
}

// The session environment end to end with a real plugin process.
func TestPluginHooks(t *testing.T) {
	e := newEnv(t, func(o *plugin.Options) { o.Home = "" })
	e.install(e.opts.Dir, "hooks", "pushenv", hooksManifest("hooks"))
	m := e.start()
	envEvents := bus.Subscribe[plugin.Event](m.Bus(), 1024)
	defer envEvents.Close()
	if _, err := m.Enable(context.Background(), "hooks", true); err != nil {
		t.Fatal(err)
	}
	e.waitState("hooks", plugin.StateRunning)

	// The session environment: pushed in Init, PATH refused with an issue. Sources say
	// whose it is (the thread store's staleness fingerprint), and the push is announced.
	c := m.SessionEnvironment(context.Background(), plugin.SpawnScope{ThreadID: "t1", ProjectID: "p1"}, true)
	if !slices.Equal(c.Env, []string{"CF_HELLO=1"}) {
		t.Fatalf("SessionEnvironment = %+v", c)
	}
	if len(c.Sources) != 1 || c.Sources[0].Plugin != "hooks" || c.Sources[0].DisplayName != "Hooks hooks" || !slices.Equal(c.Sources[0].Env, []string{"CF_HELLO=1"}) {
		t.Errorf("Sources = %+v", c.Sources)
	}
	e.eventually("EnvironmentChanged for the push", func() bool { return sawEnvChanged(envEvents, "hooks") })
	envs, _ := m.Environments("hooks")
	if len(envs) != 1 || len(envs[0].Issues) != 1 || !strings.Contains(envs[0].Issues[0], "PATH is reserved") {
		t.Errorf("Environments = %+v", envs)
	}
	if c := m.SessionEnvironment(context.Background(), plugin.SpawnScope{NoProject: true}, false); !slices.Equal(c.Env, []string{"CF_HELLO=1"}) {
		t.Errorf("a home thread got %+v: no scope is every thread", c)
	}

	// The contribution survives a restart; disabling drops it (announced).
	if _, err := m.Restart(context.Background(), "hooks"); err != nil {
		t.Fatal(err)
	}
	e.waitState("hooks", plugin.StateRunning)
	if k := e.envKeys("hooks"); k != "CF_HELLO=1" {
		t.Errorf("after a restart: env %q", k)
	}
	sawEnvChanged(envEvents, "hooks") // drained
	if _, err := m.Disable(context.Background(), "hooks"); err != nil {
		t.Fatal(err)
	}
	if !sawEnvChanged(envEvents, "hooks") {
		t.Error("no EnvironmentChanged when the plugin was disabled")
	}
	if k := e.envKeys(""); k != "" {
		t.Errorf("after disable: env %q", k)
	}
	if !strings.Contains(e.logText("hooks"), "session environment dropped") {
		t.Errorf("log: %s", e.logText("hooks"))
	}
}

// The last contribution is kept across a daemon restart; a spawn right after waits for a
// plugin still starting, and a plugin that never pushes holds a spawn only until it
// settles.
func TestSessionEnvironmentPersistsAndWaits(t *testing.T) {
	// No wait here ends at EnvWait: one that ends shows the plugin settled or pushed. go
	// test's own timeout is the guard if one does not.
	e := newEnv(t, func(o *plugin.Options) { o.EnvWait = time.Hour })
	pkg := e.install(e.opts.Dir, "hooks", "pushenv", hooksManifest("hooks"))
	m := e.start()
	if _, err := m.Enable(context.Background(), "hooks", true); err != nil {
		t.Fatal(err)
	}
	e.eventually("the push", func() bool { return e.envKeys("hooks") == "CF_HELLO=1" })
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}

	// The next daemon: the plugin no longer pushes, the saved one applies at once.
	e.setMode(pkg, "quietenv")
	m = e.start()
	c := m.SessionEnvironment(context.Background(), plugin.SpawnScope{ProjectID: "p"}, false)
	if !slices.Equal(c.Env, []string{"CF_HELLO=1"}) {
		t.Errorf("saved contribution after restart = %+v", c)
	}
	// A quiet plugin holds the spawn only until it settles.
	m.SessionEnvironment(context.Background(), plugin.SpawnScope{ProjectID: "p"}, true)
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}

	// A slow plugin, nothing saved: the spawn waits for its push.
	if _, err := e.opts.DB.Exec(`DELETE FROM plugin_environments`); err != nil {
		t.Fatal(err)
	}
	e.setMode(pkg, "slowenv")
	// It pushes 300 ms into its run, which must not race the moment it counts as settled.
	e.opts.EnvSettle = time.Hour
	m = e.start()
	c = m.SessionEnvironment(context.Background(), plugin.SpawnScope{ProjectID: "p"}, true)
	if !slices.Equal(c.Env, []string{"CF_HELLO=1"}) {
		t.Errorf("waited spawn = %+v", c)
	}

	// Removed from disk while the daemon is stopped: the next start forgets it.
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(filepath.Join(e.opts.Dir, "hooks")); err != nil {
		t.Fatal(err)
	}
	m = e.start()
	var n int
	if err := e.opts.DB.QueryRow(`SELECT count(*) FROM plugin_environments`).Scan(&n); err != nil || n != 0 {
		t.Errorf("saved environments after removal: %d, %v", n, err)
	}
	_ = m
}

// sawEnvChanged drains sub and reports whether it held an EnvironmentChanged for name.
func sawEnvChanged(sub *bus.Subscription[plugin.Event], name string) bool {
	saw := false
	for {
		select {
		case ev := <-sub.C():
			if c, ok := ev.(plugin.EnvironmentChanged); ok && c.Plugin == name {
				saw = true
			}
		default:
			return saw
		}
	}
}

// A plugin made for another Code Foundry changes no spawn: its saved contribution and its
// switch wait for the version that runs, which applies the contribution again at once.
func TestIncompatibleSessionEnvironment(t *testing.T) {
	e := newEnv(t, nil)
	pkg := e.install(e.opts.Dir, "hooks", "pushenv", hooksManifest("hooks"))
	m := e.start()
	if _, err := m.Enable(context.Background(), "hooks", true); err != nil {
		t.Fatal(err)
	}
	e.eventually("the push", func() bool { return e.envKeys("hooks") == "CF_HELLO=1" })
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}
	manifest, err := os.ReadFile(filepath.Join(pkg, "plugin.json"))
	if err != nil {
		t.Fatal(err)
	}
	older := strings.Replace(string(manifest), `"protocol": 2`, `"protocol": 1`, 1)
	if older == string(manifest) {
		t.Fatalf("no protocol in %s", manifest)
	}
	if err := os.WriteFile(filepath.Join(pkg, "plugin.json"), []byte(older), 0o600); err != nil {
		t.Fatal(err)
	}

	e.setMode(pkg, "quietenv")
	m = e.start()
	if p, _ := m.Snapshot().Plugin("hooks"); p.State != plugin.StateIncompatible || !p.Enabled {
		t.Fatalf("plugin %+v", p)
	}
	if c := m.SessionEnvironment(context.Background(), plugin.SpawnScope{ProjectID: "p"}, true); len(c.Env)+len(c.PathPrepend)+len(c.AddDirs)+len(c.Sources) != 0 {
		t.Errorf("an incompatible plugin's contribution reached a spawn: %+v", c)
	}
	if k := e.envKeys(""); k != "" {
		t.Errorf("applied environments: %q", k)
	}
	var n int
	if err := e.opts.DB.QueryRow(`SELECT count(*) FROM plugin_environments`).Scan(&n); err != nil || n != 1 {
		t.Errorf("saved environments: %d, %v", n, err)
	}

	if err := os.WriteFile(filepath.Join(pkg, "plugin.json"), manifest, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := m.Reload(context.Background()); err != nil {
		t.Fatal(err)
	}
	if c := m.SessionEnvironment(context.Background(), plugin.SpawnScope{ProjectID: "p"}, false); !slices.Equal(c.Env, []string{"CF_HELLO=1"}) {
		t.Errorf("after the update: %+v", c)
	}
}
