package plugin

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// Exercise the real watch, actor and view/update validation. The helper is
// idle so the test drives the model and watcher cursors deterministically.
func TestPackagedWatch(t *testing.T) {
	r := newDevRig(t, "true", nil)
	edit := func(name, data string) {
		t.Helper()
		write(t, filepath.Join(r.dir, name), data)
		r.tick()
		r.tick()
	}
	const entry = "ui/dist/index.html"
	write(t, filepath.Join(r.dir, entry), "<main>First</main>")
	edit("plugin.json", `{"name":"w","protocol":2,"version":"0.1.0","exec":["bin/plugin"],"surfaces":[
		{"id":"board","title":"Board","scope":"global","entry":"ui/dist/index.html"}]}`)
	r.waitState(StateRunning)
	r.m.mu.Lock()
	a := r.m.entries["w"].actor
	r.m.mu.Unlock()
	conn, builds := a.running(), r.builds()
	in, err := r.m.surf.resolve(SurfaceRef{Plugin: "w", Surface: "board"}, true)
	if err != nil {
		t.Fatal(err)
	}
	in.mu.Lock()
	in.openConn = conn
	in.mu.Unlock()
	send := func(in *instance, model int) error {
		t.Helper()
		raw, err := json.Marshal(pluginsdk.Page{Key: "builds", Title: "Builds", Model: model, Actions: []pluginsdk.PageAction{{Name: "retry", Label: "Retry"}}})
		if err != nil {
			t.Fatal(err)
		}
		params, err := json.Marshal(hostkit.ViewUpdateParams{Instance: in.key, View: raw})
		if err != nil {
			t.Fatal(err)
		}
		_, err = a.viewUpdate(t.Context(), params)
		return err
	}
	pull := func(w *watcher) *SurfaceView {
		t.Helper()
		for _, u := range in.pull(w) {
			if u.View != nil {
				return u.View
			}
		}
		return nil
	}
	if err := send(in, 1); err != nil {
		t.Fatal(err)
	}
	w := &watcher{}
	first := pull(w)
	if first == nil || first.Frontend != nil || first.PageAssets == nil || first.PageAssets.Entry != entry || first.PreferencesID == "" {
		t.Fatalf("first frame: %+v", first)
	}
	if err := send(in, 2); err != nil {
		t.Fatal(err)
	}
	next := pull(w)
	if next == nil || next.Version <= first.Version || next.PageAssets != nil || next.PreferencesID != first.PreferencesID {
		t.Fatalf("model update: %+v", next)
	}
	if fresh := pull(&watcher{}); fresh == nil || fresh.PageAssets != first.PageAssets {
		t.Fatal("reconnect missing assets")
	}
	edit(entry, "")
	if kept := pull(&watcher{}); r.plugin().DevBuild.State != DevBuildFailed || pull(w) != nil || kept == nil || kept.PageAssets != first.PageAssets {
		t.Fatal("a failed save displaced the last good page")
	}
	edit(entry, "<main>Second</main>")
	updated := pull(w)
	if updated == nil || updated.Version != next.Version || updated.PreferencesID != next.PreferencesID || updated.PageAssets == nil ||
		string(updated.PageAssets.Files[entry].Data) != "<main>Second</main>" || string(first.PageAssets.Files[entry].Data) != "<main>First</main>" {
		t.Fatalf("reload: %+v", updated)
	}
	if r.plugin().DevBuild.State != DevBuildOK || r.m.conn("w") != conn || r.builds() != builds {
		t.Fatalf("asset edits rebuilt or restarted the backend: %s", r.logText())
	}
	edit("main.go", "package main // changed")
	if r.m.conn("w") == conn || r.builds() != builds+1 {
		t.Fatal("source edit did not restart the backend")
	}
}
