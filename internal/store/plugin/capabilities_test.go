package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

func TestCapabilityUpgrade(t *testing.T) {
	ctx := t.Context()
	e := bundledEnv(t)
	e.opts.Resources = readResource(func(_ context.Context, q plugin.ResourceQuery) (json.RawMessage, error) {
		if q.Name != "pr.viewer" {
			t.Errorf("unexpected read %q", q.Name)
		}
		return json.RawMessage(`{"authenticated":true}`), nil
	})
	m := e.start()
	if _, err := m.Enable(ctx, "sample", true); err != nil {
		t.Fatal(err)
	}

	upgrade := func(version string, groups ...string) {
		t.Helper()
		if err := m.Close(); err != nil {
			t.Fatal(err)
		}
		next := bundleRelease(t, version)
		file := next["bundled/sample/plugin.json"]
		var mf pluginsdk.Manifest
		if err := json.Unmarshal(file.Data, &mf); err != nil {
			t.Fatal(err)
		}
		mf.Permissions.Capabilities = groups
		var err error
		if file.Data, err = json.Marshal(mf); err != nil {
			t.Fatal(err)
		}
		e.opts.Bundled = next
		m = e.start()
	}
	upgrade("2.0.0", "pr.read")
	p, _ := m.Snapshot().Plugin("sample")
	if p.Enabled || !p.NeedsConsent || p.Granted == nil || !slices.Equal(p.Granted.Commands, []string{"pr.show"}) {
		t.Fatalf("expanded old grant: %+v", p)
	}
	ask, err := m.Enable(ctx, "sample", false)
	if err != nil || !ask.NeedsConsent || ask.Plugin.Enabled || !strings.Contains(ask.Consent, "read pull requests") || strings.Contains(ask.Consent, "pr.dashboard") {
		t.Fatalf("wrong prompt %+v %v", ask, err)
	}
	if _, err := m.Enable(ctx, "sample", true); err != nil {
		t.Fatal(err)
	}
	upgrade("2.0.1", "pr.read")
	e.waitState("sample", plugin.StateRunning)
	p, _ = m.Snapshot().Plugin("sample")
	if p.NeedsConsent || p.Granted == nil || !p.Granted.Equal(pluginsdk.Permissions{Capabilities: []string{"pr.read"}}) || !p.Manifest.Permissions.Equal(*p.Granted) {
		t.Fatalf("lost group identity: %+v", p)
	}
	wctx, cancel := context.WithCancel(ctx)
	defer cancel()
	key, ch, err := m.WatchSurface(wctx, plugin.SurfaceRef{Plugin: "sample", Surface: "board"})
	if err != nil {
		t.Fatal(err)
	}
	w := watcher{t: t, key: key, ch: ch, cancel: cancel}
	v := w.view(key, func(v *plugin.SurfaceView) bool { return v.Frontend != nil })
	if !slices.Contains(v.Frontend.Commands, "surface.open") || !slices.Equal(v.Frontend.Events, []string{"gh"}) || !slices.Contains(v.Frontend.Reads, "pr.branch") {
		t.Fatalf("wrong runtime grants: %+v", v.Frontend)
	}
	for _, tc := range []struct {
		cmd  string
		read bool
		want error
	}{
		{"pr.viewer", true, nil},
		{"pr.viewer", false, plugin.ErrFailedPrecondition},
		{"pr.merge", false, plugin.ErrFailedPrecondition},
		{"pr.review", false, plugin.ErrFailedPrecondition},
		{"thread.list", true, plugin.ErrFailedPrecondition},
	} {
		got, err := m.CallFrontend(ctx, plugin.FrontendCall{Instance: key, Binding: v.PreferencesID, Version: v.Version, ReadOnly: tc.read, Command: tc.cmd, ArgsJSON: "{}"})
		if !errors.Is(err, tc.want) || err == nil && string(got.JSON) != `{"authenticated":true}` {
			t.Errorf("%s: %s, %v", tc.cmd, got.JSON, err)
		}
	}
	cancel()
	upgrade("2.1.0", "pr.read", "pr.review")
	p, _ = m.Snapshot().Plugin("sample")
	if !p.NeedsConsent || p.Enabled || p.Granted == nil || !slices.Equal(p.Granted.Capabilities, []string{"pr.read"}) {
		t.Fatalf("review access without approval: %+v", p)
	}
}
