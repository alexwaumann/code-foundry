package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/plugins"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

func bundleRelease(t *testing.T, version string) fstest.MapFS {
	t.Helper()
	mf := pluginsdk.Manifest{Name: "sample", DisplayName: "Sample", Protocol: pluginsdk.ProtocolVersion, Version: version,
		Surfaces: []pluginsdk.SurfaceSpec{{ID: "board", Title: "Board", Entry: "ui/index.html", Scope: "global"}}}
	data, err := json.Marshal(mf)
	if err != nil {
		t.Fatal(err)
	}
	return fstest.MapFS{
		"bundled/sample/plugin.json":   {Data: data},
		"bundled/sample/ui/index.html": {Data: []byte(version)},
		"bundled/sample/README.md":     {Data: []byte("Editing instructions")},
	}
}

func bundledEnv(t *testing.T) *env {
	t.Helper()
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return newEnv(t, func(o *plugin.Options) { o.Home = home; o.Bundled = bundleRelease(t, "1.0.0") })
}

func bundleView(t *testing.T, m *plugin.Manager, name string) string {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	key, ch, err := m.WatchSurface(ctx, plugin.SurfaceRef{Plugin: name, Surface: "board"})
	if err != nil {
		t.Fatal(err)
	}
	w := watcher{t: t, key: key, ch: ch, cancel: cancel}
	page := w.view(key, func(v *plugin.SurfaceView) bool { return v.Frontend != nil }).Frontend
	if len(page.Files) != 1 {
		t.Fatalf("only public assets should be served: %v", page.Files)
	}
	return string(page.Files[page.Entry].Data)
}

func TestBundleUpgradeAndConsent(t *testing.T) {
	ctx := t.Context()
	e := bundledEnv(t)
	m := e.start()
	p, ok := m.Snapshot().Plugin("sample")
	if !ok || p.Enabled || !p.NeedsConsent || p.Installed == nil || p.Installed.Kind != plugin.KindBundled || p.Dir != "" || p.Update != nil {
		t.Fatalf("initial %+v", p)
	}
	if _, err := os.Stat(filepath.Join(e.opts.Dir, "sample")); !os.IsNotExist(err) {
		t.Fatalf("wrote app package to disk: %v", err)
	}
	if res, err := m.Enable(ctx, "sample", false); err != nil || !res.NeedsConsent || res.Plugin.Enabled {
		t.Fatalf("consent %+v %v", res, err)
	}
	if _, err := m.Enable(ctx, "sample", true); err != nil {
		t.Fatal(err)
	}
	e.waitState("sample", plugin.StateRunning)
	if got := bundleView(t, m, "sample"); got != "1.0.0" {
		t.Fatal(got)
	}
	if _, err := m.Restart(ctx, "sample"); err != nil {
		t.Fatal(err)
	}
	e.waitState("sample", plugin.StateRunning)
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}
	e.opts.Bundled = bundleRelease(t, "1.1.0")
	m = e.start()
	e.waitState("sample", plugin.StateRunning)
	if got := bundleView(t, m, "sample"); got != "1.1.0" {
		t.Fatal(got)
	}
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}
	e.opts.Bundled = bundleRelease(t, "2.0.0")
	m = e.start()
	if p := e.waitState("sample", plugin.StateRunning); !p.Enabled || p.NeedsConsent {
		t.Fatalf("after a major update %+v", p)
	}
	if _, err := m.Disable(ctx, "sample"); err != nil {
		t.Fatal(err)
	}
	if err := m.Reload(ctx); err != nil {
		t.Fatal(err)
	}
	if p, ok = m.Snapshot().Plugin("sample"); !ok || p.Enabled {
		t.Fatalf("disabled %+v", p)
	}
}

func TestBundleRemoveAndRestore(t *testing.T) {
	ctx := t.Context()
	e := bundledEnv(t)
	m := e.start()
	if _, err := m.Enable(ctx, "sample", true); err != nil {
		t.Fatal(err)
	}
	for _, purge := range []bool{false, true} {
		if _, err := m.Uninstall(ctx, "sample", purge); err != nil {
			t.Fatal(err)
		}
		if _, ok := m.Snapshot().Plugin("sample"); ok {
			t.Fatal("still installed")
		}
		if err := m.Close(); err != nil {
			t.Fatal(err)
		}
		e.opts.Bundled = bundleRelease(t, "1.2.0")
		m = e.start()
		if _, ok := m.Snapshot().Plugin("sample"); ok {
			t.Fatal("reinstalled after upgrade")
		}
		list, err := m.Browse(ctx, true)
		if err != nil || len(list.Entries) != 1 || !list.Entries[0].Bundled || list.Entries[0].Relation != plugin.RelationNotInstalled {
			t.Fatalf("removed: %+v %v", list, err)
		}
		if _, err := m.Install(ctx, plugin.InstallRequest{Ref: "sample@9.0.0"}); !errors.Is(err, plugin.ErrNotFound) {
			t.Fatal(err)
		}
		res, err := m.Install(ctx, plugin.InstallRequest{Ref: "sample"})
		if err != nil || !res.Changed || res.Kind != plugin.KindBundled || res.Version != "1.2.0" || res.Plugin.Enabled || res.Plugin.NeedsConsent != purge {
			t.Fatalf("restore: %+v %v", res, err)
		}
		again, err := m.Install(ctx, plugin.InstallRequest{Ref: "sample"})
		if err != nil || again.Changed {
			t.Fatalf("second install: %+v %v", again, err)
		}
		list, err = m.Browse(ctx, false)
		if err != nil || len(list.Entries) != 1 || list.Entries[0].Relation != plugin.RelationInstalled {
			t.Fatalf("installed: %+v %v", list, err)
		}
	}
}

// A copy goes nowhere in Code Foundry's own folder (Options.WriteRefused), and leaves
// nothing there.
func TestBundleCopyRefusesOwnFolder(t *testing.T) {
	ctx := t.Context()
	e := bundledEnv(t)
	own := filepath.Join(e.opts.Home, "own")
	if err := os.Mkdir(own, 0o700); err != nil {
		t.Fatal(err)
	}
	e.opts.WriteRefused = func(dir string) bool { return filepath.Dir(dir) == own }
	m := e.start()
	if _, err := m.CopyBundled(ctx, "sample", "", own); !errors.Is(err, plugin.ErrInvalidArgument) || !strings.Contains(err.Error(), "Code Foundry's own folder") {
		t.Fatalf("copy into its own folder: %v", err)
	}
	if files, err := os.ReadDir(own); err != nil || len(files) != 0 {
		t.Fatalf("it wrote there: %v %v", files, err)
	}
	if _, err := m.CopyBundled(ctx, "sample", "", ""); err != nil {
		t.Fatalf("copy into home: %v", err)
	}
}

func TestBundleEditableCopy(t *testing.T) {
	ctx := t.Context()
	e := bundledEnv(t)
	m := e.start()
	if _, err := m.Enable(ctx, "sample", true); err != nil {
		t.Fatal(err)
	}
	existing := filepath.Join(e.opts.Home, "code-foundry-plugin-existing")
	if err := os.Mkdir(existing, 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := m.CopyBundled(ctx, "sample", "existing", ""); !errors.Is(err, plugin.ErrFailedPrecondition) || !strings.Contains(err.Error(), "already exists") {
		t.Fatalf("folder conflict: %v", err)
	}
	if files, err := os.ReadDir(existing); err != nil || len(files) != 0 {
		t.Fatalf("modified existing folder: %v %v", files, err)
	}
	p, err := m.CopyBundled(ctx, "sample", "", "")
	if err != nil || p.Name != "my-sample" || p.Manifest.DisplayName != "My Sample" || p.Enabled || !p.NeedsConsent || !p.Dev || p.DevPath != filepath.Join(e.opts.Home, "code-foundry-plugin-my-sample") {
		t.Fatalf("copy: %+v %v", p, err)
	}
	if text, err := os.ReadFile(filepath.Join(p.DevPath, "README.md")); err != nil || string(text) != "Editing instructions" {
		t.Fatalf("author files: %s %v", text, err)
	}
	if err := os.WriteFile(filepath.Join(p.DevPath, "ui", "index.html"), []byte("local edits"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"my-sample", "sample", "../escape", "new"} {
		if _, err := m.CopyBundled(ctx, "sample", name, ""); err == nil {
			t.Fatalf("accepted %q", name)
		}
	}
	if _, err := m.CopyBundled(ctx, p.Name, "other", ""); !errors.Is(err, plugin.ErrNotFound) {
		t.Fatal(err)
	}
	if _, err := m.CopyBundled(ctx, "sample", "other", t.TempDir()); !errors.Is(err, plugin.ErrInvalidArgument) {
		t.Fatal(err)
	}
	if _, err := m.Enable(ctx, p.Name, true); err != nil {
		t.Fatal(err)
	}
	e.waitState(p.Name, plugin.StateRunning)
	if got := bundleView(t, m, p.Name); got != "local edits" {
		t.Fatal(got)
	}
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}
	e.opts.Bundled = bundleRelease(t, "1.2.0")
	m = e.start()
	e.waitState("sample", plugin.StateRunning)
	e.waitState(p.Name, plugin.StateRunning)
	if got := bundleView(t, m, "sample"); got != "1.2.0" {
		t.Fatal(got)
	}
	if got := bundleView(t, m, p.Name); got != "local edits" {
		t.Fatal(got)
	}
	if _, err := m.Uninstall(ctx, p.Name, false); err != nil {
		t.Fatal(err)
	}
	if _, err := m.CopyBundled(ctx, "sample", p.Name, ""); !errors.Is(err, plugin.ErrFailedPrecondition) {
		t.Fatalf("reused saved state: %v", err)
	}
	if _, err := os.Stat(p.Dir); err != nil {
		t.Fatal(err)
	}
}

func TestBundleCollision(t *testing.T) {
	ctx := t.Context()
	e := bundledEnv(t)
	pkg := filepath.Join(e.opts.Dir, "sample")
	local := bundleRelease(t, "0.2.0")
	src, err := fs.Sub(local, "bundled/sample")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.CopyFS(pkg, src); err != nil {
		t.Fatal(err)
	}
	m := e.start()
	if p, ok := m.Snapshot().Plugin("sample"); !ok || p.Manifest.Version != "0.2.0" || p.Installed != nil {
		t.Fatalf("local install lost %+v", p)
	}
	if _, err := m.Enable(ctx, "sample", true); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(pkg, filepath.Join(e.root, "moved")); err != nil {
		t.Fatal(err)
	}
	if err := m.Reload(ctx); err != nil {
		t.Fatal(err)
	}
	if _, ok := m.Snapshot().Plugin("sample"); ok {
		t.Fatal("inherited local identity")
	}

	e = bundledEnv(t)
	m = e.start()
	if _, err := m.Enable(ctx, "sample", true); err != nil {
		t.Fatal(err)
	}
	if err := os.CopyFS(filepath.Join(e.opts.Dir, "sample"), src); err != nil {
		t.Fatal(err)
	}
	if err := m.Reload(ctx); err != nil {
		t.Fatal(err)
	}
	if p, ok := m.Snapshot().Plugin("sample"); !ok || p.State != plugin.StateFailed || !strings.Contains(p.LastError, "conflicts") {
		t.Fatalf("folder inherited bundle consent: %+v", p)
	}
	if _, err := m.Enable(ctx, "sample", true); !errors.Is(err, plugin.ErrFailedPrecondition) {
		t.Fatal(err)
	}
}

// The pull request views' built-in is on, asks nothing and runs no program; a copy of it is an
// ordinary plugin that waits for the user, with both views to choose.
func TestBundledPullRequestsCopy(t *testing.T) {
	e := bundledEnv(t)
	e.opts.Bundled = plugins.Bundled
	m := e.start()
	const name = "pull-requests"
	original, ok := m.Snapshot().Plugin(name)
	if !ok || !original.Enabled || original.NeedsConsent || len(original.Manifest.Exec) > 0 || original.BuiltIn["queue"] != hostkit.ViewPRs || original.BuiltIn["detail"] != hostkit.ViewPR {
		t.Fatalf("expected the built-in of both views, got %+v", original)
	}
	c, err := m.CopyBundled(t.Context(), name, "my-queue", "")
	if err != nil {
		t.Fatal(err)
	}
	if !c.Dev || c.Enabled || !c.NeedsConsent || len(c.Manifest.Surfaces) != 2 ||
		c.Manifest.Surfaces[0].Provides != hostkit.ViewPRs || c.Manifest.Surfaces[1].Provides != hostkit.ViewPR {
		t.Fatalf("expected independent queue and detail views, got %+v", c)
	}
	for _, file := range []string{"src/app.tsx", "ui/lib/app.js", "sdk.d.ts", "tsconfig.json", "package.json"} {
		if data, err := os.ReadFile(filepath.Join(c.DevPath, file)); err != nil || len(data) == 0 {
			t.Errorf("%s: expected an editable TypeScript package: %v", file, err)
		}
	}
}

func TestBundleCatalog(t *testing.T) {
	dirs, err := fs.ReadDir(plugins.Bundled, "bundled")
	if err != nil {
		t.Fatal(err)
	}
	e := newEnv(t, func(o *plugin.Options) { o.Bundled = plugins.Bundled })
	m := e.start()
	for _, d := range dirs {
		if !d.IsDir() {
			continue
		}
		// Off until the user agrees, but for a view's built-in, which is on and asks nothing.
		p, ok := m.Snapshot().Plugin(d.Name())
		if !ok || p.Enabled != (len(p.BuiltIn) > 0) || p.NeedsConsent == p.Enabled || p.Installed == nil || p.Installed.Kind != plugin.KindBundled || len(p.Issues) > 0 {
			t.Errorf("invalid shipped package %s: %+v", d.Name(), p)
		}
	}
}

func TestBundleRegistryNames(t *testing.T) {
	ctx := t.Context()
	for _, existing := range []bool{false, true} {
		g := newRegRig(t)
		if existing {
			g.publish(g.build("sample", "2.0.0"))
			before := g.start()
			if _, err := before.Install(ctx, plugin.InstallRequest{Ref: "sample"}); err != nil {
				t.Fatal(err)
			}
			if err := before.Close(); err != nil {
				t.Fatal(err)
			}
		}
		g.opts.Bundled = bundleRelease(t, "1.0.0")
		g.publish(g.build("sample", "3.0.0"))
		m := g.start()
		list, err := m.Browse(ctx, true)
		if err != nil || len(list.Entries) != 1 || list.Entries[0].Bundled == existing {
			t.Fatalf("existing=%v: browse %+v %v", existing, list, err)
		}
		updates, err := m.CheckUpdates(ctx, false)
		if err != nil || (len(updates) == 1) != existing || len(updates) > 1 {
			t.Fatalf("existing=%v: updates %+v %v", existing, updates, err)
		}
		if !existing {
			if _, err := m.Uninstall(ctx, "sample", true); err != nil {
				t.Fatal(err)
			}
		}
		res, err := m.Install(ctx, plugin.InstallRequest{Ref: "sample", Force: true})
		if err != nil {
			t.Fatal(err)
		}
		if existing && res.Kind != plugin.KindRegistry || !existing && res.Kind != plugin.KindBundled {
			t.Fatalf("existing=%v: install chose %s", existing, res.Kind)
		}
	}
}

func TestBundleInvalidAsset(t *testing.T) {
	e := bundledEnv(t)
	bad := bundleRelease(t, "1.0.0")
	delete(bad, "bundled/sample/ui/index.html")
	e.opts.Bundled = bad
	if _, ok := e.start().Snapshot().Plugin("sample"); ok {
		t.Fatal("incomplete package accepted")
	}
}
