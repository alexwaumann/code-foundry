package plugin

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/ui"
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
	edit("plugin.json", `{"name":"w","protocol":1,"version":"0.1.0","exec":["bin/plugin"],"surfaces":[
		{"id":"board","title":"Board","scope":"global","entry":"ui/dist/index.html"},
		{"id":"detail","title":"Detail","scope":"thread"}]}`)
	r.waitState(StateRunning)
	r.m.mu.Lock()
	a := r.m.entries["w"].actor
	r.m.mu.Unlock()
	conn, builds := a.running(), r.builds()
	open := func(id string) *instance {
		t.Helper()
		ref := SurfaceRef{Plugin: "w", Surface: id}
		if id == "detail" {
			ref.Context.ActiveThreadID = "s-1"
		}
		in, err := r.m.surf.resolve(ref, true)
		if err != nil {
			t.Fatal(err)
		}
		in.mu.Lock()
		in.openConn = conn
		in.mu.Unlock()
		return in
	}
	send := func(in *instance, v ui.View) error {
		t.Helper()
		raw, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		params, err := json.Marshal(pluginsdk.ViewUpdateParams{Instance: in.key, View: raw})
		if err != nil {
			t.Fatal(err)
		}
		_, err = a.viewUpdate(t.Context(), params)
		return err
	}
	in := open("board")
	pull := func(w *watcher) *SurfaceView {
		t.Helper()
		for _, u := range in.pull(w) {
			if u.View != nil {
				return u.View
			}
		}
		return nil
	}
	model := func(n int) ui.View {
		t.Helper()
		v, err := ui.NewPackagedView("builds", "Builds", n, ui.EventButton("retry", "Retry", "retry"))
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	if err := send(open("detail"), model(0)); err == nil || !strings.Contains(err.Error(), "declare an entry") {
		t.Fatalf("page without an entry: %v", err)
	}
	if err := send(in, model(1)); err != nil {
		t.Fatal(err)
	}
	w := &watcher{}
	first := pull(w)
	if first == nil || first.Frontend != nil || first.PageAssets == nil || first.PageAssets.Entry != entry || first.PreferencesID == "" {
		t.Fatalf("first frame: %+v", first)
	}
	if err := send(in, model(2)); err != nil {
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
	if err := send(in, ui.View{Nodes: []ui.Node{ui.NewText("info", ui.Plain("Native"))}}); err != nil {
		t.Fatal(err)
	}
	if native := pull(w); native == nil || native.PageAssets != nil {
		t.Fatal("files on native view")
	}
	if err := send(in, model(3)); err != nil {
		t.Fatal(err)
	}
	if back := pull(w); back == nil || back.PageAssets != updated.PageAssets {
		t.Fatal("switching back lost the new files")
	}
	edit("main.go", "package main // changed")
	if r.m.conn("w") == conn || r.builds() != builds+1 {
		t.Fatal("source edit did not restart the backend")
	}
}
