package plugin_test

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// A plugin is trusted from the moment the user adds it: no later manifest asks again,
// whatever it declares and whichever runtime it uses.
func TestUpdatesNeverAskAgain(t *testing.T) {
	page := func(mf *pluginsdk.Manifest) {
		mf.Exec, mf.Commands = nil, nil
		mf.Surfaces = []pluginsdk.SurfaceSpec{{ID: "board", Title: "Board", Entry: "ui/index.html"}}
	}
	for _, tt := range []struct {
		name         string
		first, after func(*pluginsdk.Manifest)
	}{
		{"a new version", nil, func(mf *pluginsdk.Manifest) { mf.Version = "2.0.0" }},
		{"page to executable", page, func(*pluginsdk.Manifest) {}},
		{"executable to page", nil, page},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ctx := t.Context()
			e := newEnv(t, nil)
			install := func(edit func(*pluginsdk.Manifest)) {
				mf := testManifest("hello")
				if edit != nil {
					edit(&mf)
				}
				dir := e.install(e.opts.Dir, "hello", "ok", mf)
				if err := os.MkdirAll(filepath.Join(dir, "ui"), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(dir, "ui", "index.html"), []byte("page"), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			install(tt.first)
			m := e.start()
			if _, err := m.Enable(ctx, "hello", true); err != nil {
				t.Fatal(err)
			}
			before := e.waitState("hello", plugin.StateRunning)
			install(tt.after)
			if err := m.Reload(ctx); err != nil {
				t.Fatal(err)
			}
			p := e.waitState("hello", plugin.StateRunning)
			if !p.Enabled || p.NeedsConsent || !p.ConsentedAt.Equal(before.ConsentedAt) {
				t.Fatalf("after the update: %+v", p)
			}
			// Turned off by the user, it stays off across updates and restarts, and turning
			// it on asks nothing.
			if _, err := m.Disable(ctx, "hello"); err != nil {
				t.Fatal(err)
			}
			install(tt.first)
			if err := m.Close(); err != nil {
				t.Fatal(err)
			}
			m = e.start()
			if p := e.waitState("hello", plugin.StateDisabled); p.Enabled || p.NeedsConsent {
				t.Fatalf("turned off, then updated: %+v", p)
			}
			if res, err := m.Enable(ctx, "hello", false); err != nil || res.NeedsConsent {
				t.Fatalf("enable: %+v, %v", res, err)
			}
			e.waitState("hello", plugin.StateRunning)
		})
	}
}

// What an older Code Foundry left behind: a row saying off and a log saying who did it.
func TestPluginsAnUpdateTurnedOffComeBack(t *testing.T) {
	const at = "2026-12-01T10:00:00.000Z host "
	for _, tt := range []struct {
		name, log, rotated string
		never              bool // never consented
		enabled            bool
	}{
		{"permissions changed", at + "running\n" + at + "disabled: its permissions changed\n", "", false, true},
		{"runtime changed", at + "disabled: the plugin switched between packaged pages and an executable\n", "", false, true},
		{"the line rotated", at + "updated 1.0.0 → 1.1.0 from x\n", at + "disabled: its permissions changed\n", false, true},
		{"turned off by the user", at + "running\n" + at + "disabled\n", "", false, false},
		{"turned off by the user later", at + "disabled: its permissions changed\n" + at + "enabled with consent to: x\n" + at + "disabled\n", "", false, false},
		{"the plugin printed the line", at + "disabled\n2026-12-01T10:00:00.000Z stderr disabled: its permissions changed\n", "", false, false},
		{"no log", "", "", false, false},
		{"never added", at + "disabled: its permissions changed\n", "", true, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ctx := t.Context()
			e := newEnv(t, nil)
			e.install(e.opts.Dir, "hello", "ok", testManifest("hello"))
			consented := 1
			if tt.never {
				consented = 0
			}
			if _, err := e.opts.DB.ExecContext(ctx, `INSERT INTO plugins (name, enabled, granted_json, consented_at, updated_at) VALUES ('hello', 0, '{"secrets":true}', ?, 1)`, consented); err != nil {
				t.Fatal(err)
			}
			if err := os.MkdirAll(e.opts.LogDir, 0o700); err != nil {
				t.Fatal(err)
			}
			for suffix, text := range map[string]string{"": tt.log, ".1": tt.rotated} {
				if text == "" {
					continue
				}
				if err := os.WriteFile(filepath.Join(e.opts.LogDir, "hello.log"+suffix), []byte(text), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			m := e.start()
			want := plugin.StateDisabled
			if tt.enabled {
				want = plugin.StateRunning
			}
			if p := e.waitState("hello", want); p.Enabled != tt.enabled || p.NeedsConsent != tt.never {
				t.Fatalf("after the upgrade: %+v", p)
			}
			if !tt.enabled {
				return
			}
			// The user's choice holds from then on.
			if _, err := m.Disable(ctx, "hello"); err != nil {
				t.Fatal(err)
			}
			if err := m.Close(); err != nil {
				t.Fatal(err)
			}
			e.start()
			if p := e.waitState("hello", plugin.StateDisabled); p.Enabled {
				t.Fatal("came back after the user turned it off")
			}
		})
	}
}

// A folder that appears on disk is off until the user enables it.
func TestDroppedFolderWaitsForTheUser(t *testing.T) {
	e := newEnv(t, nil)
	m := e.start()
	e.install(e.opts.Dir, "hello", "ok", testManifest("hello"))
	if err := m.Reload(t.Context()); err != nil {
		t.Fatal(err)
	}
	if p := e.waitState("hello", plugin.StateDisabled); p.Enabled || !p.NeedsConsent || p.Consent == "" {
		t.Fatalf("dropped folder: %+v", p)
	}
	if _, err := m.Restart(t.Context(), "hello"); !errors.Is(err, plugin.ErrFailedPrecondition) {
		t.Fatalf("restart: %v", err)
	}
}
