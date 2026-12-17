package plugin_test

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pagestorage"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

func TestPagePreferences(t *testing.T) {
	ctx := t.Context()
	e := newEnv(t, func(o *plugin.Options) {
		o.Facts = &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1"}, "s-2": {ID: "s-2"}}}
	})
	m := e.start()
	install := func(dir string, version int, force bool) {
		t.Helper()
		if err := os.MkdirAll(filepath.Join(dir, "ui"), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "ui", "index.html"), []byte("<p>demo</p>"), 0600); err != nil {
			t.Fatal(err)
		}
		manifest := fmt.Sprintf(`{"name":"demo","protocol":1,"uiVersion":2,"version":"1.0.0","surfaces":[
			{"id":"board","title":"Board","scope":"global","entry":"ui/index.html","preferenceVersion":%d},
			{"id":"detail","title":"Detail","scope":"thread","entry":"ui/index.html"}]}`, version)
		if err := os.WriteFile(filepath.Join(dir, "plugin.json"), []byte(manifest), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := m.Dev(ctx, dir, true, false, force); err != nil {
			t.Fatal(err)
		}
		e.waitState("demo", plugin.StateRunning)
	}
	open := func(surface, thread string) *plugin.SurfaceView {
		t.Helper()
		wctx, cancel := context.WithCancel(ctx)
		defer cancel()
		key, ch, err := m.WatchSurface(wctx, plugin.SurfaceRef{Plugin: "demo", Surface: surface, Context: command.Context{ActiveThreadID: thread}})
		if err != nil {
			t.Fatal(err)
		}
		w := watcher{t: t, key: key, ch: ch, cancel: cancel}
		return w.view("page binding", func(v *plugin.SurfaceView) bool { return v.Frontend != nil && v.PreferencesID != "" })
	}
	save := func(v *plugin.SurfaceView, data string, want error) {
		t.Helper()
		if _, err := m.PagePreferences(v.Instance, v.PreferencesID, &data); !errors.Is(err, want) {
			t.Fatalf("save %s: %v, want %v", v.Instance, err, want)
		}
	}
	read := func(v *plugin.SurfaceView, want string) {
		t.Helper()
		if got, err := m.PagePreferences(v.Instance, v.PreferencesID, nil); err != nil || got != want {
			t.Fatalf("read %s: %q, %v, want %q", v.Instance, got, err, want)
		}
	}
	dir := t.TempDir()
	install(dir, 1, false)
	board, one, two := open("board", ""), open("detail", "s-1"), open("detail", "s-2")
	const pins = `{"pins":["a","b"]}`
	save(board, pins, nil)
	save(one, `[1]`, nil)
	save(board, `"`+strings.Repeat("é", 4096)+`"`, plugin.ErrInvalidArgument)
	save(board, `{`, plugin.ErrInvalidArgument)
	read(two, "")
	read(one, `[1]`)
	read(open("board", "s-1"), pins)
	if _, err := m.PagePreferences(one.Instance, board.PreferencesID, nil); !errors.Is(err, plugin.ErrFailedPrecondition) {
		t.Fatal("accepted binding for another page", err)
	}
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}
	m = e.start()
	e.waitState("demo", plugin.StateRunning)
	read(open("board", ""), pins)
	save(board, "null", plugin.ErrFailedPrecondition)
	if _, err := m.Uninstall(ctx, "demo", false); err != nil {
		t.Fatal(err)
	}
	install(dir, 1, false)
	read(open("board", ""), pins)
	install(dir, 2, false)
	read(open("board", ""), "")
	install(dir, 1, false)
	read(open("board", ""), "")
	one = open("detail", "s-1")
	read(one, `[1]`)
	save(one, "null", nil)
	read(one, "")
	save(one, `[2]`, nil)
	install(t.TempDir(), 1, true)
	read(open("detail", "s-1"), "")
	save(one, `[3]`, plugin.ErrFailedPrecondition)
	board = open("board", "")
	save(board, pins, nil)
	if _, err := m.Uninstall(ctx, "demo", true); err != nil {
		t.Fatal(err)
	}
	save(board, "null", plugin.ErrFailedPrecondition)
	if _, err := os.Stat(filepath.Join(e.opts.DataDir, "demo")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("data survived purge", err)
	}
}

func TestPagePreferenceQuota(t *testing.T) {
	// Even a full store permits clearing one page. Its neighbours survive.
	e := newEnv(t, nil)
	dir := filepath.Join(e.opts.Dir, "demo")
	if err := os.MkdirAll(filepath.Join(dir, "ui"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "ui", "index.html"), []byte("ok"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "plugin.json"), []byte(`{"name":"demo","version":"1.0.0","protocol":1,"uiVersion":2,"surfaces":[{"id":"board","title":"Board","scope":"global","entry":"ui/index.html"}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	m := e.start()
	ctx := t.Context()
	if _, err := m.Enable(ctx, "demo", true); err != nil {
		t.Fatal(err)
	}
	e.waitState("demo", plugin.StateRunning)
	key, ch, err := m.WatchSurface(ctx, plugin.SurfaceRef{Plugin: "demo", Surface: "board"})
	if err != nil {
		t.Fatal(err)
	}
	w := watcher{t: t, key: key, ch: ch}
	v := w.view("page", func(v *plugin.SurfaceView) bool { return v.Frontend != nil })
	file := filepath.Join(e.opts.DataDir, "demo", ".cf-view", "storage.json")
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte("null"), 0600); err != nil {
		t.Fatal(err)
	}
	data := "1"
	if _, err := m.PagePreferences(key, v.PreferencesID, &data); err != nil {
		t.Fatal(err)
	}
	other := `"` + strings.Repeat("x", 255<<10) + `"`
	if _, err := pagestorage.Set(filepath.Dir(file), "other", &other, "plugin", e.opts.Log); err != nil {
		t.Fatal(err)
	}
	data = `"` + strings.Repeat("z", 8190) + `"`
	if _, err := m.PagePreferences(key, v.PreferencesID, &data); !errors.Is(err, plugin.ErrInvalidArgument) {
		t.Fatal("over quota", err)
	}
	if got, err := m.PagePreferences(key, v.PreferencesID, nil); err != nil || got != "1" {
		t.Fatal("lost saved value", got, err)
	}
	data = "null"
	if _, err := m.PagePreferences(key, v.PreferencesID, &data); err != nil {
		t.Fatal(err)
	}
	all, err := pagestorage.Read(filepath.Dir(file), e.opts.Log)
	if err != nil || len(all) != 1 || string(all["other"]) != other {
		t.Fatal("changed another record", err)
	}
}
