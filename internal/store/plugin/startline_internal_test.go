package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// A plugin's start line ("running", "ready: …") is in its log before it is published as
// Running: once it is, a page opens or a call reaches it and its own lines follow, and a reader
// of the log must not find them before the line that says it started.
func TestStartLineComesBeforeRunning(t *testing.T) {
	root := t.TempDir()
	opts := Options{
		Dir: filepath.Join(root, "plugins"), DataDir: filepath.Join(root, "data"), LogDir: filepath.Join(root, "logs"),
		DB: dbtest.Open(t), Commands: command.NewRegistry(), Log: slog.New(slog.DiscardHandler), Bus: bus.New(),
		Shell: "/bin/sh", InitTimeout: 5 * time.Second, ShutdownTimeout: time.Second, KillGrace: time.Second,
	}
	// proc runs a process (the test binary in helper mode "ok"); front only has pages.
	proc := filepath.Join(opts.Dir, "proc")
	b, _ := json.Marshal(pluginsdk.Manifest{Name: "proc", Version: "0.1.0", Protocol: pluginsdk.ProtocolVersion, Exec: []string{"bin/plugin"}})
	write(t, filepath.Join(proc, "plugin.json"), string(b))
	write(t, filepath.Join(proc, "bin", "plugin"), fmt.Sprintf("#!/bin/sh\nCF_PLUGIN_HELPER=ok exec '%s'\n", HelperBin(t)))
	if err := os.Chmod(filepath.Join(proc, "bin", "plugin"), 0o755); err != nil {
		t.Fatal(err)
	}
	front := filepath.Join(opts.Dir, "front")
	write(t, filepath.Join(front, "plugin.json"), fmt.Sprintf(
		`{"name":"front","version":"0.1.0","protocol":%d,"surfaces":[{"id":"main","title":"F","scope":"global","entry":"ui/index.html"}]}`, pluginsdk.ProtocolVersion))
	write(t, filepath.Join(front, "ui", "index.html"), "<!doctype html>")

	m, err := New(opts)
	if err != nil {
		t.Fatal(err)
	}
	if err := m.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = m.Close() })
	events := bus.Subscribe[Event](opts.Bus, 256)
	defer events.Close()

	for _, tt := range []struct{ name, line string }{{"proc", "running"}, {"front", "ready: "}} {
		e, ok := m.entry(tt.name)
		if !ok {
			t.Fatalf("no plugin %s", tt.name)
		}
		// What the plugin's state was, as published, when its start line was written. The
		// buffer calls logged with the line in its tail and its lock held.
		at := make(chan State, 1)
		lb := e.logs
		lb.mu.Lock()
		published := lb.logged
		lb.logged = func() {
			if l := lb.lines[len(lb.lines)-1]; l.Source == "host" && strings.HasPrefix(l.Text, tt.line) {
				p, _ := m.Snapshot().Plugin(tt.name)
				select {
				case at <- p.State:
				default: // a second start: the first one is what the test reads
				}
			}
			published()
		}
		lb.mu.Unlock()

		if _, err := m.Enable(context.Background(), tt.name, true); err != nil {
			t.Fatal(err)
		}
		for running := false; !running; {
			if c, ok := (<-events.C()).(Changed); ok && c.Plugin.Name == tt.name {
				running = c.Plugin.State == StateRunning
			}
		}
		if s := <-at; s == StateRunning {
			t.Errorf("%s: its start line %q was written after it was published as running", tt.name, tt.line)
		}
	}
}
