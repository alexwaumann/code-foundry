package plugin

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

func TestDecodePage(t *testing.T) {
	const raw = `{"key":"board","title":"Board","summary":"Open runs","model":{"id":9007199254740993},"actions":[{"name":"refresh","label":"Refresh runs"}]}`
	page, canon, err := decodePage(hostkit.ViewUpdateParams{View: json.RawMessage(raw)})
	if err != nil || page.Key != "board" || string(canon) != raw {
		t.Fatalf("page %+v, %v:\n%s", page, err, canon)
	}
	for _, tt := range []struct {
		view string
		want string
	}{
		{`[1]`, "must be a JSON object"},
		{`{"key":"board","title":"Board","x":"` + strings.Repeat("a", maxRawPage) + `"}`, "at most"},
		{`{"key":"board","title":"Board","nodes":[]}`, "nodes"},
		{`{"key":"board","title":"Board","html":"<p>User-supplied layout</p>"}`, "html"},
		{`{"key":"board","title":"Board","actions":[{"name":"open","label":"Open","command":"thread.open"}]}`, "command"},
		{`{"key":"board","title":"Board","actions":[{"name":"x","label":"one"},{"name":"x","label":"two"}]}`, "duplicate"},
		{`{"key":"board","title":"Board","actions":[{"key":"open","label":"Open"}]}`, "key"},
		{`{"key":"board","title":"Board","requests":["save"]}`, "requests"},
	} {
		if _, _, err := decodePage(hostkit.ViewUpdateParams{View: json.RawMessage(tt.view)}); err == nil || !strings.Contains(err.Error(), tt.want) {
			t.Errorf("%.80s: %v, want one with %q", tt.view, err, tt.want)
		}
	}
}

func TestPageRevision(t *testing.T) {
	r := newDevRig(t, "true", nil)
	write(t, filepath.Join(r.dir, "ui/index.html"), "<main>Page</main>")
	write(t, filepath.Join(r.dir, "plugin.json"), `{"name":"w","protocol":2,"version":"0.1.0","exec":["bin/plugin"],"surfaces":[{"id":"board","title":"Board","scope":"global","entry":"ui/index.html"}]}`)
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
	send := func(raw string) (uint64, error) {
		t.Helper()
		params, err := json.Marshal(hostkit.ViewUpdateParams{Instance: in.key, View: json.RawMessage(raw)})
		if err != nil {
			t.Fatal(err)
		}
		res, err := a.viewUpdate(t.Context(), params)
		if err != nil {
			return 0, err
		}
		return res.(hostkit.ViewUpdateResult).Version, nil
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
	const refused = `page: json: unknown field "nodes"`
	// The tab says that its first page was refused.
	if _, err := send(`{"nodes":[]}`); err == nil || !strings.Contains(err.Error(), refused) {
		t.Fatalf("an unknown field: %v", err)
	}
	if st := state(); st.Phase != PhaseFailed || !strings.Contains(st.Message, "w sent a page that Code Foundry cannot show: "+refused) || !strings.Contains(st.Message, "code-foundry plugin logs w") {
		t.Fatalf("state %+v", st)
	}
	issue("surface board: its last page was rejected: " + refused)
	ver, err := send(`{"key":"board","title":"Board","actions":[{"name":"clear","label":"Clear"}]}`)
	if err != nil {
		t.Fatal(err)
	}
	if st := state(); st.Phase != PhaseLive {
		t.Fatalf("state %+v", st)
	}
	issue("")
	// One that is live stays when the next is refused.
	if _, err := send(`{"key":"cf-board","title":"Board"}`); err == nil {
		t.Fatal("accepted a reserved key")
	}
	if st := state(); st.Phase != PhaseLive {
		t.Fatalf("state %+v", st)
	}
	if _, err = send(`{"key":"board","title":"Board"}`); err != nil {
		t.Fatal(err)
	}
	if _, err = r.m.Act(t.Context(), ActRequest{Instance: in.key, Version: ver, Action: "clear"}); !errors.Is(err, ErrFailedPrecondition) {
		t.Fatalf("stale action: %v", err)
	}
	if _, err = r.m.Act(t.Context(), ActRequest{Instance: in.key, Action: "clear"}); err == nil || !strings.Contains(err.Error(), "no action") {
		t.Fatalf("withdrawn action: %v", err)
	}
}
