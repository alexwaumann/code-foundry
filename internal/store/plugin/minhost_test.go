package plugin_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/registry"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/pack"
)

// The running Code Foundry in these tests, older than the 0.31.0 the new versions need.
const oldHost = "v0.29.2"

// buildNeeding is build with the manifest's minHostVersion set.
func (g *regRig) buildNeeding(name, version, minHost string) pack.Result {
	g.t.Helper()
	mf := testManifest(name)
	mf.Version, mf.MinHostVersion = version, minHost
	dir := g.install(filepath.Join(g.src, version+"-"+minHost), name, "ok", mf)
	r, err := pack.Tarball(dir, g.served, registry.Platform())
	if err != nil {
		g.t.Fatal(err)
	}
	return r
}

// stagingLeft lists what the installs left in the staging folder.
func stagingLeft(t *testing.T, m *plugin.Options) []string {
	t.Helper()
	ents, err := os.ReadDir(filepath.Join(m.Dir, plugin.StagingDir))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	var out []string
	for _, e := range ents {
		out = append(out, e.Name())
	}
	return out
}

func TestMinHostRegistryEntry(t *testing.T) {
	g := newRegRig(t)
	g.opts.HostVersion = oldHost
	ctx := context.Background()
	g.publish(g.buildNeeding("needy", "1.0.0", "0.31.0"))
	g.publish(g.build("hello", "0.1.0"))
	m := g.start()
	sub := bus.Subscribe[plugin.Event](m.Bus(), 256)
	defer sub.Close()

	// Browse says so, with the versions to show.
	br, err := m.Browse(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range br.Entries {
		want := plugin.UpdateNeed("")
		if e.Name == "needy" {
			want = plugin.NeedsAppUpdate
		}
		if e.NeedsUpdate != want || e.Host != "0.29.2" || (want != "") != (e.NeedsHost == "0.31.0") {
			t.Errorf("%s: needs %q %q (host %q), want %q", e.Name, e.NeedsUpdate, e.NeedsHost, e.Host, want)
		}
	}

	// Install is refused from the index, before any download.
	_, err = m.Install(ctx, plugin.InstallRequest{Ref: "needy"})
	const msg = "needy 1.0.0 needs Code Foundry 0.31.0 or newer; this is 0.29.2"
	if !errors.Is(err, plugin.ErrFailedPrecondition) || !strings.Contains(err.Error(), msg) {
		t.Fatalf("install = %v, want failed precondition %q", err, msg)
	}
	if phases := progressPhases(sub, "needy"); strings.Contains(phases, "downloading") {
		t.Errorf("progress = %s: downloaded anyway", phases)
	}
	if _, ok := m.Snapshot().Plugin("needy"); ok {
		t.Error("installed anyway")
	}
	if left := stagingLeft(t, &g.opts); len(left) != 0 {
		t.Errorf("staging left %v", left)
	}

	// An installed plugin's newer version that needs a newer Code Foundry is held, not
	// an update: no offer, Update all passes over it, the check says why.
	if _, err := m.Install(ctx, plugin.InstallRequest{Ref: "hello"}); err != nil {
		t.Fatal(err)
	}
	g.publish(g.buildNeeding("hello", "0.2.0", "0.31.0"))
	ups, err := m.CheckUpdates(ctx, true)
	want := plugin.PluginUpdate{Name: "hello", Current: "0.1.0", Version: "0.2.0", Registry: g.srv.URL + "/index.json", NeedsHost: "0.31.0", Host: "0.29.2"}
	if err != nil || len(ups) != 1 || ups[0] != want {
		t.Fatalf("check = %+v, %v; want %+v", ups, err, want)
	}
	p, _ := m.Snapshot().Plugin("hello")
	if p.Update != nil || p.HeldUpdate == nil || p.HeldUpdate.Version != "0.2.0" || p.HeldUpdate.MinHost != "0.31.0" || p.HeldUpdate.Host != "0.29.2" {
		t.Fatalf("snapshot update %+v, held %+v", p.Update, p.HeldUpdate)
	}
	done, err := m.Update(ctx, "", false, false)
	if err != nil || len(done) != 1 || done[0].Updated || done[0].Error != "" {
		t.Fatalf("update all = %+v, %v", done, err)
	}
	if p, _ := m.Snapshot().Plugin("hello"); p.Manifest.Version != "0.1.0" {
		t.Fatalf("updated to %s anyway", p.Manifest.Version)
	}
	br, _ = m.Browse(ctx, false)
	for _, e := range br.Entries {
		if e.Name == "hello" && (e.Relation != plugin.RelationUpdate || e.NeedsUpdate != plugin.NeedsAppUpdate) {
			t.Errorf("browse hello: %+v", e)
		}
	}

	// A version this Code Foundry runs is an update again.
	g.publish(g.buildNeeding("hello", "0.2.1", "0.29.0"))
	ups, err = m.CheckUpdates(ctx, true)
	if err != nil || len(ups) != 1 || ups[0].Version != "0.2.1" || ups[0].NeedsHost != "" {
		t.Fatalf("check = %+v, %v", ups, err)
	}
	if p, _ := m.Snapshot().Plugin("hello"); p.Update == nil || p.Update.Version != "0.2.1" || p.HeldUpdate != nil {
		t.Fatalf("snapshot update %+v, held %+v", p.Update, p.HeldUpdate)
	}
}

func TestMinHostGitHubRelease(t *testing.T) {
	g := newRegRig(t)
	g.opts.HostVersion = oldHost
	ctx := context.Background()
	g.ghRelease("o/ghp", g.buildNeeding("gh-plugin", "0.2.0", "0.31.0"))
	m := g.start()

	// No index to say so: the release is downloaded, its manifest read, and the install
	// refused before anything is put in place.
	_, err := m.Install(ctx, plugin.InstallRequest{Ref: "o/ghp", Enable: true, Consent: true})
	const msg = "gh-plugin 0.2.0 needs Code Foundry 0.31.0 or newer; this is 0.29.2"
	if !errors.Is(err, plugin.ErrFailedPrecondition) || !strings.Contains(err.Error(), msg) || strings.Contains(err.Error(), "not a valid package") {
		t.Fatalf("install = %v, want failed precondition %q", err, msg)
	}
	if _, ok := m.Snapshot().Plugin("gh-plugin"); ok {
		t.Error("installed anyway")
	}
	if _, err := os.Lstat(filepath.Join(g.opts.Dir, "gh-plugin")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("package dir: %v", err)
	}
	if left := stagingLeft(t, &g.opts); len(left) != 0 {
		t.Errorf("staging left %v", left)
	}

	// Installed at a version it runs, the repository's newer release that needs a newer
	// Code Foundry is held; its manifest is read once per version, not once per check.
	g.ghRelease("o/ghp", g.buildNeeding("gh-plugin", "0.1.0", ""))
	if _, err := m.Install(ctx, plugin.InstallRequest{Ref: "o/ghp@v0.1.0"}); err != nil {
		t.Fatal(err)
	}
	g.ghRelease("o/ghp", g.buildNeeding("gh-plugin", "0.4.0", "0.31.0"))
	resolves := func() int {
		n := 0
		for _, c := range g.gh.Calls() {
			if strings.HasPrefix(strings.Join(c, " "), "release view v0.4.0 -R o/ghp") {
				n++
			}
		}
		return n
	}
	for range 2 {
		ups, err := m.CheckUpdates(ctx, false)
		want := plugin.PluginUpdate{Name: "gh-plugin", Current: "0.1.0", Version: "0.4.0", Registry: "https://github.com/o/ghp", Ref: "o/ghp@v0.4.0", NeedsHost: "0.31.0", Host: "0.29.2"}
		if err != nil || len(ups) != 1 || ups[0] != want {
			t.Fatalf("check = %+v, %v; want %+v", ups, err, want)
		}
	}
	if n := resolves(); n != 1 {
		t.Errorf("release v0.4.0 resolved %d times in two checks, want 1", n)
	}
	if p, _ := m.Snapshot().Plugin("gh-plugin"); p.Update != nil || p.HeldUpdate == nil || p.HeldUpdate.Version != "0.4.0" {
		t.Errorf("snapshot update %+v, held %+v", p.Update, p.HeldUpdate)
	}
	if left := stagingLeft(t, &g.opts); len(left) != 0 {
		t.Errorf("staging left %v", left)
	}
	if done, err := m.Update(ctx, "gh-plugin", false, false); err != nil || len(done) != 1 || done[0].Updated {
		t.Fatalf("update = %+v, %v", done, err)
	}
}

// A package already on disk that needs a newer Code Foundry (a dev link, or one
// installed before a downgrade) does not start, and says why.
func TestMinHostRefusesStart(t *testing.T) {
	for _, tt := range []struct {
		name, host string
		starts     bool
	}{
		{name: "older", host: oldHost},
		{name: "new enough", host: "v0.31.0", starts: true},
		{name: "tip of it", host: "v0.31.0-tip.3", starts: true},
		{name: "dev build", host: "dev", starts: true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t, func(o *plugin.Options) { o.HostVersion = tt.host })
			mf := testManifest("hello")
			mf.MinHostVersion = "0.31.0"
			e.install(e.opts.Dir, "hello", "ok", mf)
			m := e.start()
			_, err := m.Enable(context.Background(), "hello", true)
			if tt.starts {
				if err != nil {
					t.Fatal(err)
				}
				e.waitState("hello", plugin.StateRunning)
				return
			}
			const says = "Test hello 0.1.0 needs Code Foundry 0.31.0 or newer; this is 0.29.2"
			if !errors.Is(err, plugin.ErrFailedPrecondition) || !strings.Contains(err.Error(), says) {
				t.Fatalf("enable: %v", err)
			}
			p := e.waitState("hello", plugin.StateIncompatible)
			if p.LastError != says || p.NeedsUpdate != plugin.NeedsAppUpdate || p.Restarts != 0 {
				t.Fatalf("%+v", p)
			}
		})
	}
}

// laterManifest is what a release of a plugin may look like once Code Foundry can do more: it has
// words and shapes that this one refuses, and says which one it needs.
const laterManifest = `{
	"name": "later", "displayName": "Later", "version": "0.5.0", "protocol": 2, "exec": ["bin/plugin"], "minHostVersion": "0.31.0",
	"commands": [{"name": "greet", "title": "Greet", "menus": ["board"], "args": [{"name": "when", "type": "date", "context": "board"}]}],
	"wakes": {"tick": {"title": "Tick"}},
	"surfaces": [{"id": "main", "title": "Main", "scope": "board", "provides": "board", "when": "board.open", "entry": "ui/index.html"}]
}`

// What a plugin needs is read before the rest of its manifest: a word in it that a later Code
// Foundry knows is not called a mistake, however the plugin gets here.
func TestMinHostBeforeTheRestOfTheManifest(t *testing.T) {
	const needs = "needs Code Foundry 0.31.0 or newer; this is 0.29.2"
	ctx := context.Background()
	// later puts the package in a new folder of dir.
	later := func(t *testing.T, e *env, dir string) string {
		t.Helper()
		pkg := e.install(dir, "later", "ok", testManifest("later"))
		if err := os.WriteFile(filepath.Join(pkg, "plugin.json"), []byte(laterManifest), 0o600); err != nil {
			t.Fatal(err)
		}
		return pkg
	}
	refused := func(t *testing.T, err error) {
		t.Helper()
		if err == nil || !strings.Contains(err.Error(), needs) || strings.Contains(err.Error(), "unknown") {
			t.Errorf("err = %v, want %q", err, needs)
		}
	}

	t.Run("in the plugins folder", func(t *testing.T) {
		e := newEnv(t, func(o *plugin.Options) { o.HostVersion = oldHost })
		later(t, e, e.opts.Dir)
		m := e.start()
		_, err := m.Enable(ctx, "later", true)
		refused(t, err)
		p := e.waitState("later", plugin.StateIncompatible)
		if p.LastError != "Later 0.5.0 "+needs || p.NeedsUpdate != plugin.NeedsAppUpdate {
			t.Errorf("%+v", p)
		}
	})
	t.Run("a linked folder", func(t *testing.T) {
		e := newEnv(t, func(o *plugin.Options) { o.HostVersion = oldHost })
		pkg := later(t, e, t.TempDir())
		_, err := e.start().Dev(ctx, pkg, true, false, false)
		refused(t, err)
	})
	t.Run("a GitHub release", func(t *testing.T) {
		g := newRegRig(t)
		g.opts.HostVersion = oldHost
		pkg := later(t, g.env, t.TempDir())
		g.ghRelease("o/later", g.pack(pkg, "later", "0.5.0"))
		m := g.start()
		_, err := m.Install(ctx, plugin.InstallRequest{Ref: "o/later", Enable: true, Consent: true})
		refused(t, err)
		if _, ok := m.Snapshot().Plugin("later"); ok {
			t.Error("installed anyway")
		}
	})
	t.Run("an update from GitHub", func(t *testing.T) {
		g := newRegRig(t)
		g.opts.HostVersion = oldHost
		g.ghRelease("o/later", g.build("later", "0.1.0"))
		m := g.start()
		if _, err := m.Install(ctx, plugin.InstallRequest{Ref: "o/later"}); err != nil {
			t.Fatal(err)
		}
		g.ghRelease("o/later", g.pack(later(t, g.env, t.TempDir()), "later", "0.5.0"))
		if _, err := m.CheckUpdates(ctx, true); err != nil {
			t.Fatal(err)
		}
		p, _ := m.Snapshot().Plugin("later")
		if p.Update != nil || p.HeldUpdate == nil || p.HeldUpdate.Version != "0.5.0" || p.HeldUpdate.MinHost != "0.31.0" {
			t.Errorf("update %+v, held %+v", p.Update, p.HeldUpdate)
		}
	})
	t.Run("new enough", func(t *testing.T) {
		e := newEnv(t, func(o *plugin.Options) { o.HostVersion = "v0.31.0" })
		later(t, e, e.opts.Dir)
		if _, err := e.start().Enable(ctx, "later", true); err == nil || strings.Contains(err.Error(), "needs Code Foundry") {
			t.Errorf("err = %v, want what is wrong with the manifest", err)
		}
	})
}

// pack is a release tarball of the package in dir, which the packer's own check of the manifest
// may refuse: it is another Code Foundry's.
func (g *regRig) pack(dir, name, version string) pack.Result {
	g.t.Helper()
	r := pack.Result{Name: name, Version: version, Platform: registry.Platform(), Base: pack.FileName(name, version, registry.Platform())}
	r.File = filepath.Join(g.t.TempDir(), r.Base)
	f, err := os.Create(r.File)
	if err != nil {
		g.t.Fatal(err)
	}
	if err := errors.Join(pack.Write(dir, f), f.Close()); err != nil {
		g.t.Fatal(err)
	}
	if r.SHA256, err = registry.SHA256File(r.File); err != nil {
		g.t.Fatal(err)
	}
	return r
}

// A registry that corrects an entry in place, its version kept, changes whether it can be
// installed: Browse's watchers hear of it as they do of a new version.
func TestRegistryCorrectionInPlace(t *testing.T) {
	g := newRegRig(t)
	g.opts.HostVersion = oldHost
	ctx := context.Background()
	g.publish(g.build("hello", "0.1.0"))
	m := g.start()
	sub := bus.Subscribe[plugin.Event](m.Bus(), 256)
	defer sub.Close()
	changed := func() bool {
		for {
			select {
			case ev := <-sub.C():
				if _, ok := ev.(plugin.RegistryChanged); ok {
					return true
				}
			default:
				return false
			}
		}
	}
	if br, err := m.Browse(ctx, true); err != nil || len(br.Entries) != 1 || br.Entries[0].NeedsUpdate != "" {
		t.Fatalf("browse = %+v, %v", br, err)
	}
	changed()
	for _, tt := range []struct {
		name    string
		correct func(*pack.Entry)
		want    plugin.UpdateNeed
	}{
		{name: "protocol", correct: func(e *pack.Entry) { e.Protocol = 1 }, want: plugin.NeedsPluginUpdate},
		{name: "host it needs", correct: func(e *pack.Entry) { e.MinHostVersion = "0.31.0" }, want: plugin.NeedsAppUpdate},
		{name: "description", correct: func(e *pack.Entry) { e.Description = "Says hello" }},
	} {
		e := g.entries["hello"]
		saved := e
		tt.correct(&e)
		g.entries["hello"] = e
		g.writeIndex()
		br, err := m.Browse(ctx, true)
		if err != nil || len(br.Entries) != 1 || br.Entries[0].Version != "0.1.0" || br.Entries[0].NeedsUpdate != tt.want {
			t.Fatalf("%s: browse = %+v, %v", tt.name, br, err)
		}
		if !changed() {
			t.Errorf("%s corrected: no RegistryChanged", tt.name)
		}
		g.entries["hello"] = saved
		g.writeIndex()
		if _, err := m.Browse(ctx, true); err != nil || !changed() {
			t.Fatalf("%s put back: %v, or no RegistryChanged", tt.name, err)
		}
	}
}
