package plugin_test

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// A plugin put in the plugins folder by hand, given a new plugin.json, or taken out is seen
// without a rescan being asked for.
func TestPluginsFolderIsWatched(t *testing.T) {
	e := newEnv(t, nil)
	m := e.start()
	sub := bus.Subscribe[plugin.Event](e.opts.Bus, 256)
	defer sub.Close()
	m.WatchFolder(t.Context())

	pkg := filepath.Join(e.opts.Dir, "by-hand")
	write := func(version string) {
		t.Helper()
		if err := os.MkdirAll(pkg, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(pkg, "plugin.json"), []byte(`{"name":"by-hand","version":"`+version+`"}`), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	// seen waits for the event that says what the folder holds now.
	seen := func(what string, ok func(plugin.Event) bool) {
		t.Helper()
		timeout := time.After(10 * time.Second)
		for {
			select {
			case ev := <-sub.C():
				if ok(ev) {
					return
				}
			case <-timeout:
				t.Fatalf("%s was not seen", what)
			}
		}
	}
	version := func(v string) func(plugin.Event) bool {
		return func(ev plugin.Event) bool {
			c, ok := ev.(plugin.Changed)
			return ok && c.Plugin.Name == "by-hand" && c.Plugin.Manifest.Version == v
		}
	}

	write("0.1.0")
	seen("a package put in by hand", version("0.1.0"))
	write("0.2.0")
	seen("its new plugin.json", version("0.2.0"))
	if err := os.RemoveAll(pkg); err != nil {
		t.Fatal(err)
	}
	seen("the package taken out", func(ev plugin.Event) bool {
		r, ok := ev.(plugin.Removed)
		return ok && r.Name == "by-hand"
	})
}
