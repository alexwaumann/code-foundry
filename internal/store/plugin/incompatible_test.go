package plugin_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// A plugin made for another Code Foundry, enabled when Code Foundry was updated (or went
// back): it stays listed with its consent, switch and data, says what has to be updated
// everywhere, never starts, and the version that runs goes on where it was.
func TestIncompatiblePlugin(t *testing.T) {
	const surfaces = `"commands":[{"name":"greet","title":"Greet"}],"surfaces":[{"id":"board","title":"Board"}]`
	for _, tt := range []struct {
		name, manifest, says string
		needs                plugin.UpdateNeed
	}{
		{"older", `{"name":"hello","displayName":"Hello","version":"0.2.9","protocol":1,"uiVersion":2,"exec":["bin/plugin"],` + surfaces + `}`,
			"Hello 0.2.9 was made for an older Code Foundry and needs an update", plugin.NeedsPluginUpdate},
		{"no protocol", `{"name":"hello","displayName":"Hello","version":"0.2.9","exec":["bin/plugin"],` + surfaces + `}`,
			"Hello 0.2.9 was made for an older Code Foundry and needs an update", plugin.NeedsPluginUpdate},
		// Fields that are gone, or that have another shape now, are left out.
		{"fields of another shape", `{"name":"hello","displayName":"Hello","version":"0.2.9","protocol":1,"exec":"bin/plugin",` +
			`"permissions":["api"],"uiVersion":"2","sessionEnv":"yes",` + surfaces + `}`,
			"Hello 0.2.9 was made for an older Code Foundry and needs an update", plugin.NeedsPluginUpdate},
		{"newer", `{"name":"hello","displayName":"Hello","version":"3.0.0","protocol":3,"exec":["bin/plugin"],"futureField":{"x":1},` + surfaces + `}`,
			"Hello 3.0.0 was made for a newer Code Foundry: update Code Foundry to use it", plugin.NeedsAppUpdate},
	} {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t, nil)
			pkg := e.install(e.opts.Dir, "hello", "ok", testManifest("hello"))
			e.install(e.opts.Dir, "other", "ok", testManifest("other"))
			m := e.start()
			ctx := t.Context()
			for _, name := range []string{"hello", "other"} {
				if _, err := m.Enable(ctx, name, true); err != nil {
					t.Fatal(err)
				}
				e.waitState(name, plugin.StateRunning)
			}
			if _, err := e.invoke("plugin.hello.remember", map[string]string{"word": "kept"}, command.Context{}); err != nil {
				t.Fatal(err)
			}
			if err := m.Close(); err != nil {
				t.Fatal(err)
			}
			manifest, err := os.ReadFile(filepath.Join(pkg, "plugin.json"))
			if err != nil {
				t.Fatal(err)
			}
			write := func(data string) {
				t.Helper()
				if err := os.WriteFile(filepath.Join(pkg, "plugin.json"), []byte(data), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			write(tt.manifest)

			e.reg = command.NewRegistry()
			e.opts.Commands = e.reg
			m = e.start()
			e.waitState("other", plugin.StateRunning)
			p, ok := m.Snapshot().Plugin("hello")
			if !ok || p.State != plugin.StateIncompatible || p.NeedsUpdate != tt.needs || p.LastError != tt.says ||
				!p.Enabled || p.NeedsConsent || p.Restarts != 0 || len(p.Issues) != 0 || p.Manifest.DisplayName != "Hello" {
				t.Fatalf("plugin %+v", p)
			}
			if _, ok := e.reg.Get("plugin.hello.greet"); ok {
				t.Error("its commands are listed")
			}
			if _, err := m.Enable(ctx, "hello", true); !errors.Is(err, plugin.ErrFailedPrecondition) || err.Error() != tt.says {
				t.Errorf("enable: %v", err)
			}
			if _, err := m.Restart(ctx, "hello"); !errors.Is(err, plugin.ErrFailedPrecondition) || err.Error() != tt.says {
				t.Errorf("restart: %v", err)
			}
			// The tab it had open says what to do, and is no failure.
			wctx, cancel := context.WithCancel(ctx)
			key, ch, err := m.WatchSurface(wctx, plugin.SurfaceRef{Plugin: "hello", Surface: "board", Context: command.Context{ActiveThreadID: "s-1"}})
			if err != nil {
				t.Fatalf("tab: %v", err)
			}
			w := watcher{t: t, key: key, ch: ch, cancel: cancel}
			if st := w.state("down", plugin.PhasePluginDown); st.Message != tt.says || st.PluginState != plugin.StateIncompatible {
				t.Errorf("tab %+v", st)
			}
			cancel()

			// Turned off and on by the user while it waits: the switch is theirs.
			if _, err := m.Disable(ctx, "hello"); err != nil {
				t.Fatal(err)
			}
			if p, _ := m.Snapshot().Plugin("hello"); p.State != plugin.StateIncompatible || p.Enabled {
				t.Errorf("disabled: %+v", p)
			}
			// The version that runs: on where it was, its consent and secret kept.
			write(string(manifest))
			if err := m.Reload(ctx); err != nil {
				t.Fatal(err)
			}
			if p := e.waitState("hello", plugin.StateDisabled); p.NeedsConsent || p.LastError != "" || p.NeedsUpdate != "" {
				t.Errorf("updated %+v", p)
			}
			if res, err := m.Enable(ctx, "hello", false); err != nil || res.NeedsConsent {
				t.Fatalf("enable after the update: %+v, %v", res, err)
			}
			e.waitState("hello", plugin.StateRunning)
			if r, err := e.invoke("plugin.hello.recall", nil, command.Context{}); err != nil || r.Message != "kept" {
				t.Errorf("its secret: %+v, %v", r, err)
			}
		})
	}
}

// The author of a plugin is told what to change in plugin.json.
func TestIncompatibleDevPlugin(t *testing.T) {
	e := newEnv(t, func(o *plugin.Options) { o.Home = "" })
	src := e.install(t.TempDir(), "hello", "ok", testManifest("hello"))
	m := e.start()
	if _, err := m.Dev(t.Context(), src, true, false, false); err != nil {
		t.Fatal(err)
	}
	e.waitState("hello", plugin.StateRunning)
	if err := os.WriteFile(filepath.Join(src, "plugin.json"), []byte(`{"name":"hello","version":"0.1.0","exec":["bin/plugin"]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := m.Reload(t.Context()); err != nil {
		t.Fatal(err)
	}
	const says = "hello 0.1.0 was made for an older Code Foundry and needs an update (its plugin.json has no protocol, and this Code Foundry runs protocol 2)"
	if p := e.waitState("hello", plugin.StateIncompatible); p.LastError != says {
		t.Errorf("dev plugin: %q", p.LastError)
	}
	e.reg.SetAbsences(m)
	if _, err := e.invoke("plugin.hello.greet", nil, command.Context{}); err == nil || err.Error() != says {
		t.Errorf("its command: %v", err)
	}
	if _, err := m.Dev(t.Context(), src, true, false, true); !errors.Is(err, plugin.ErrInvalidArgument) || !strings.Contains(err.Error(), says) {
		t.Errorf("plugin dev: %v", err)
	}
}
