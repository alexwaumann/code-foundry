package plugin

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

func TestDecodePage(t *testing.T) {
	const raw = `{"key":"board","title":"Board","summary":"Open runs","model":{"id":9007199254740993},"actions":[{"key":"refresh","label":"Refresh runs"}]}`
	page, canon, err := decodePage(pluginsdk.ViewUpdateParams{UIVersion: 2, View: json.RawMessage(raw)})
	if err != nil || page.Key != "board" || string(canon) != raw {
		t.Fatalf("page %+v, %v:\n%s", page, err, canon)
	}
	for _, tt := range []struct {
		version int
		view    string
		want    string
	}{
		{0, `{"nodes":[]}`, "Host.UpdatePage"},
		{2, `[1]`, "must be a JSON object"},
		{2, `{"key":"board","title":"Board","x":"` + strings.Repeat("a", maxRawPage) + `"}`, "at most"},
		{2, `{"key":"board","title":"Board","nodes":[]}`, "nodes"},
		{2, `{"key":"board","title":"Board","html":"<p>User-supplied layout</p>"}`, "html"},
		{2, `{"key":"board","title":"Board","actions":[{"key":"open","label":"Open","command":"thread.open"}]}`, "command"},
		{2, `{"key":"board","title":"Board","actions":[{"key":"x","label":"one"},{"key":"x","label":"two"}]}`, "duplicate"},
	} {
		if _, _, err := decodePage(pluginsdk.ViewUpdateParams{UIVersion: tt.version, View: json.RawMessage(tt.view)}); err == nil || !strings.Contains(err.Error(), tt.want) {
			t.Errorf("%.80s: %v, want one with %q", tt.view, err, tt.want)
		}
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
	state := func() SurfaceState {
		in.mu.Lock()
		defer in.mu.Unlock()
		return in.state
	}
	issue := func(want string) {
		t.Helper()
		if got := strings.Join(r.m.surf.issuesOf("w"), ", "); got != want {
			t.Errorf("issues %q, want %q", got, want)
		}
	}
	const refused = "this view is not an HTML page: build the plugin with a current pluginsdk and send it with Host.UpdatePage (uiVersion 2)"
	// A view of a plugin built with an SDK from before pages: the tab says so.
	if _, err := send(0, `{"nodes":[]}`); err == nil || !strings.Contains(err.Error(), refused) {
		t.Fatalf("a view that is no page: %v", err)
	}
	if st := state(); st.Phase != PhaseFailed || !strings.Contains(st.Message, "w sent a page that Code Foundry cannot show: "+refused) || !strings.Contains(st.Message, "code-foundry plugin logs w") {
		t.Fatalf("state %+v", st)
	}
	issue("surface board: its last page was rejected: " + refused)
	ver, err := send(2, `{"key":"board","title":"Board","actions":[{"key":"clear","label":"Clear"}]}`)
	if err != nil {
		t.Fatal(err)
	}
	if st := state(); st.Phase != PhaseLive {
		t.Fatalf("state %+v", st)
	}
	issue("")
	// One that is live stays when the next is refused.
	if _, err := send(2, `{"key":"cf-board","title":"Board"}`); err == nil {
		t.Fatal("accepted a reserved key")
	}
	if st := state(); st.Phase != PhaseLive {
		t.Fatalf("state %+v", st)
	}
	if _, err = send(2, `{"key":"board","title":"Board"}`); err != nil {
		t.Fatal(err)
	}
	if _, err = r.m.Act(t.Context(), ActRequest{Instance: in.key, Version: ver, Key: "clear"}); !errors.Is(err, ErrFailedPrecondition) {
		t.Fatalf("stale action: %v", err)
	}
	if _, err = r.m.Act(t.Context(), ActRequest{Instance: in.key, Key: "clear"}); err == nil || !strings.Contains(err.Error(), "no action") {
		t.Fatalf("withdrawn action: %v", err)
	}
}
