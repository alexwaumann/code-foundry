package thread

import (
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/paths"
)

// Every spawn gets the protocol rules and its own TMPDIR, made at spawn; removing the
// thread removes it, and New removes those of threads that are gone (and keeps files).
func TestSpawnChildContext(t *testing.T) {
	t.Parallel()
	root := filepath.Join(t.TempDir(), "tmp")
	pagesRoot := filepath.Join(t.TempDir(), "pages")
	withRoot := func(o *Options) { o.TmpRoot, o.PagesRoot = root, pagesRoot }
	e := newEnv(t, withRoot)
	s := e.connected(CreateOptions{PermissionMode: PermissionSupervised})
	spec := e.spec(s.ID)
	i := slices.Index(spec.Argv, "--allowedTools")
	if i < 0 || !slices.Equal(spec.Argv[i+1:min(i+1+len(ProtocolAllowedTools), len(spec.Argv))], ProtocolAllowedTools) {
		t.Errorf("argv = %q, want the protocol rules", spec.Argv)
	}
	dir := filepath.Join(root, s.ID)
	if !slices.Contains(spec.Env, "TMPDIR="+dir) {
		t.Errorf("env = %q, want TMPDIR=%s", spec.Env, dir)
	}
	pages := filepath.Join(pagesRoot, s.ID)
	if !slices.Contains(spec.Env, paths.EnvPages+"="+pages) || !slices.Contains(addDirs(spec.Argv), pagesRoot) {
		t.Errorf("env = %q, argv = %q; want %s=%s and --add-dir for the whole folder of artifacts", spec.Env, spec.Argv, paths.EnvPages, pages)
	}
	for _, d := range []string{dir, pages} {
		if fi, err := os.Stat(d); err != nil || !fi.IsDir() {
			t.Fatalf("%s not made: %v", d, err)
		}
		if err := os.WriteFile(filepath.Join(d, "bench.html"), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	kept := e.connected(CreateOptions{})
	if err := e.m.Remove(e.ctx(), s.ID); err != nil {
		t.Fatal(err)
	}
	for _, d := range []string{dir, pages} {
		if _, err := os.Stat(d); !os.IsNotExist(err) {
			t.Errorf("%s after remove: %v", d, err)
		}
	}

	var strays []string
	for _, r := range []string{root, pagesRoot} {
		stray := filepath.Join(r, "s-00000000dead") // named as a thread's: the folder of artifacts keeps any other
		if err := os.MkdirAll(filepath.Join(stray, "prof"), 0o700); err != nil {
			t.Fatal(err)
		}
		strays = append(strays, stray)
	}
	// A file in a root is the app's own (the pages root's welcome.html): New keeps it.
	var files []string
	for _, r := range []string{root, pagesRoot} {
		f := filepath.Join(r, "welcome.html")
		if err := os.WriteFile(f, []byte("page"), 0o600); err != nil {
			t.Fatal(err)
		}
		files = append(files, f)
	}
	e.restart(withRoot)
	for _, f := range files {
		if b, err := os.ReadFile(f); err != nil || string(b) != "page" {
			t.Errorf("%s after New = %q, %v; want it kept", f, b, err)
		}
	}
	for _, stray := range strays {
		if _, err := os.Stat(stray); !os.IsNotExist(err) {
			t.Errorf("a gone thread's %s after New: %v", stray, err)
		}
	}
	for _, r := range []string{root, pagesRoot} {
		if _, err := os.Stat(filepath.Join(r, kept.ID)); err != nil {
			t.Errorf("a thread's directory after New: %v", err)
		}
	}
}

// On a home from before 1.0.0 the artifacts folder has a link with its old name, which threads
// from before were told: Claude gets it as a folder too, so that a path through it is allowed.
// A home without it gets the folder alone.
func TestSpawnPagesLink(t *testing.T) {
	t.Parallel()
	for _, linked := range []bool{true, false} {
		home := t.TempDir()
		artifacts, link := filepath.Join(home, "artifacts"), filepath.Join(home, "pages")
		if linked {
			if err := os.Symlink("artifacts", link); err != nil {
				t.Fatal(err)
			}
		}
		e := newEnv(t, func(o *Options) { o.PagesRoot, o.PagesLink = artifacts, link })
		s := e.connected(CreateOptions{})
		got := addDirs(e.spec(s.ID).Argv)
		want := []string{artifacts}
		if linked {
			want = append(want, link)
		}
		if i := slices.Index(got, artifacts); i < 0 || !slices.Equal(got[i:i+len(want)], want) || !linked && slices.Contains(got, link) {
			t.Errorf("linked %v: --add-dir %q, want %q", linked, got, want)
		}
	}
}
