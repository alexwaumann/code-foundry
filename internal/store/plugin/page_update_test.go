package plugin

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

func TestPageUpdate(t *testing.T) {
	const raw = `{"key":"board","title":"Board","summary":"Open runs","model":{"id":9007199254740993},"actions":[{"key":"refresh","label":"Refresh runs"}]}`
	v, canon, errs := validatePage(json.RawMessage(raw))
	if len(errs) > 0 {
		t.Fatal(errs)
	}
	if len(v.Nodes) != 0 || v.Page == nil || !v.Page.Packaged || !strings.Contains(string(canon), "9007199254740993") {
		t.Fatalf("unexpected page: %s", canon)
	}
	idx := buildIndex(v)
	el, err := idx.find("refresh", "")
	if err != nil || el.label != "Refresh runs" || el.actionName() != "refresh" || el.kind != pluginsdk.ActClick || len(idx.order) != 1 {
		t.Fatalf("action: %+v, %v", el, err)
	}
	if _, _, errs := validateView(canon, "w", pluginsdk.Permissions{}); len(errs) == 0 {
		t.Error("UI 1 forged host details")
	}
	for _, bad := range []string{
		`{"key":"board","title":"Board","nodes":[]}`,
		`{"key":"board","title":"Board","html":"<p>User-supplied layout</p>"}`,
		`{"key":"board","title":"Board","actions":[{"key":"open","label":"Open","command":"thread.open"}]}`,
		`{"key":"board","title":"Board","actions":[{"key":"open","label":"Open","event":"other"}]}`,
		`{"key":"board","title":"Board","actions":[{"key":"x","label":"one"},{"key":"x","label":"two"}]}`,
	} {
		if _, _, errs := validatePage(json.RawMessage(bad)); len(errs) == 0 {
			t.Fatalf("accepted %s", bad)
		}
	}
}

func TestPageMigrationWarning(t *testing.T) {
	for _, tc := range []struct {
		name, fields string
		warn         bool
	}{
		{"legacy", `"exec":["app"],"surfaces":[{"id":"board","title":"Board"}]`, true},
		{"old frontend", `"surfaces":[{"id":"board","title":"Board","entry":"ui/index.html"}]`, true},
		{"current", `"uiVersion":2,"surfaces":[{"id":"board","title":"Board","entry":"ui/index.html"}]`, false},
		{"backend", `"exec":["app"]`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			write(t, filepath.Join(dir, "plugin.json"), `{"name":"w","protocol":1,"version":"1.0.0",`+tc.fields+`}`)
			_, warnings, err := readManifest(dir)
			if err != nil || (len(warnings) > 0) != tc.warn || tc.warn && !strings.Contains(warnings[0], "uiVersion 2") {
				t.Fatalf("warnings %v, err %v", warnings, err)
			}
		})
	}
}

func TestPageRevision(t *testing.T) {
	r := newDevRig(t, "true", nil)
	write(t, filepath.Join(r.dir, "ui/index.html"), "<main>Page</main>")
	write(t, filepath.Join(r.dir, "plugin.json"), `{"name":"w","protocol":1,"uiVersion":2,"version":"0.1.0","exec":["bin/plugin"],"surfaces":[{"id":"board","title":"Board","scope":"global","entry":"ui/index.html"}]}`)
	r.tick()
	r.tick()
	r.waitState(StateRunning)
	r.m.mu.Lock()
	a := r.m.entries["w"].actor
	r.m.mu.Unlock()
	in, err := r.m.surf.resolve(SurfaceRef{Plugin: "w", Surface: "board"}, true)
	if err != nil {
		t.Fatal(err)
	}
	conn := a.running()
	in.mu.Lock()
	in.openConn = conn
	in.mu.Unlock()
	send := func(version int, raw string) (uint64, error) {
		t.Helper()
		params, err := json.Marshal(pluginsdk.ViewUpdateParams{Instance: in.key, UIVersion: version, View: json.RawMessage(raw)})
		if err != nil {
			t.Fatal(err)
		}
		res, err := a.viewUpdate(t.Context(), params)
		if err != nil {
			return 0, err
		}
		return res.(pluginsdk.ViewUpdateResult).Version, nil
	}
	if _, err := send(0, `{"nodes":[]}`); err == nil || !strings.Contains(err.Error(), "UpdatePage") {
		t.Fatalf("legacy update: %v", err)
	}
	ver, err := send(2, `{"key":"board","title":"Board","actions":[{"key":"clear","label":"Clear"}]}`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = send(2, `{"key":"board","title":"Board"}`); err != nil {
		t.Fatal(err)
	}
	if _, err = r.m.Act(t.Context(), ActRequest{Instance: in.key, Version: ver, Key: "clear"}); !errors.Is(err, ErrFailedPrecondition) {
		t.Fatalf("stale action: %v", err)
	}
	if _, err = r.m.Act(t.Context(), ActRequest{Instance: in.key, Key: "clear"}); err == nil || !strings.Contains(err.Error(), "no acting element") {
		t.Fatalf("withdrawn action: %v", err)
	}
}
