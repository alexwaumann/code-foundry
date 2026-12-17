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

// A plugin from before pages, enabled when Code Foundry was updated: it stays listed with its
// consent and its data, says what it needs everywhere, never starts, and its next version goes
// on where it was.
func TestOldPlugin(t *testing.T) {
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
	write(`{"name":"hello","displayName":"Hello","version":"0.2.9","protocol":1,"exec":["bin/plugin"],"commands":[{"name":"greet","title":"Greet"}],"surfaces":[{"id":"board","title":"Board"}]}`)

	e.reg = command.NewRegistry()
	e.opts.Commands = e.reg
	m = e.start()
	e.waitState("other", plugin.StateRunning)
	const says = "Hello 0.2.9 was made for an older Code Foundry and needs an update: its surfaces are not HTML pages (uiVersion 2 in plugin.json)"
	p, ok := m.Snapshot().Plugin("hello")
	if !ok || p.State != plugin.StateFailed || p.LastError != says || !p.Enabled || p.NeedsConsent || p.Restarts != 0 || len(p.Issues) != 0 {
		t.Fatalf("plugin %+v", p)
	}
	if _, err := m.Enable(ctx, "hello", true); err == nil || !strings.Contains(err.Error(), says) {
		t.Errorf("enable: %v", err)
	}
	if p, err := m.Restart(ctx, "hello"); err != nil || p.State != plugin.StateFailed || p.LastError != says {
		t.Errorf("restart: %+v, %v", p, err)
	}
	// The tab it had open.
	wctx, cancel := context.WithCancel(ctx)
	key, ch, err := m.WatchSurface(wctx, plugin.SurfaceRef{Plugin: "hello", Surface: "board", Context: command.Context{ActiveThreadID: "s-1"}})
	if err == nil {
		w := watcher{t: t, key: key, ch: ch, cancel: cancel}
		if st := w.state("down", plugin.PhasePluginDown); st.Message != says || st.PluginState != plugin.StateFailed {
			t.Errorf("tab %+v", st)
		}
	} else if !errors.Is(err, plugin.ErrFailedPrecondition) {
		t.Errorf("tab: %v", err)
	}
	cancel()

	write(string(manifest))
	if err := m.Reload(ctx); err != nil {
		t.Fatal(err)
	}
	if p := e.waitState("hello", plugin.StateRunning); p.NeedsConsent || p.LastError != "" {
		t.Errorf("updated %+v", p)
	}
	if r, err := e.invoke("plugin.hello.recall", nil, command.Context{}); err != nil || r.Message != "kept" {
		t.Errorf("its secret: %+v, %v", r, err)
	}
}
