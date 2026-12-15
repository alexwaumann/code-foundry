package preview

import (
	"os"
	"path/filepath"
	"syscall"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/paths"
)

// isGuarded is f.Guarded(p), which a Sweep must agree with. Every table about Guarded asks
// through it.
func isGuarded(t *testing.T, f Floor, p string) bool {
	t.Helper()
	want := f.Guarded(p)
	if got := f.Sweep()(p); got != want {
		t.Errorf("a Sweep says %v of %s, Guarded %v", got, p, want)
	}
	return want
}

// A Sweep agrees with Guarded about every path of a home with everything awkward in it,
// whichever it was asked about before, and about names that are not there.
func TestSweepAgreesWithGuarded(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h := func(rel string) string { return filepath.Join(home, rel) }
	for _, rel := range []string{
		".code-foundry/daemon.token", ".code-foundry/logs/a.log", ".code-foundry/worktrees/app/wt/.ssh/x", ".code-foundry/pages/p/p.html",
		".ssh/id", ".ssh/deep/er/key", ".netrc", "src/a/b/c.go", "src/a/b/d.go", "src/.ssh/fixture", "src/other/daemon.token",
		"src/other/db.sqlite", "src/other/worktrees/x/main.go", "src/lib.js",
	} {
		write(t, h(rel), "x")
	}
	for link, target := range map[string]string{
		"src/key": ".ssh/id", "src/keys": ".ssh/deep", "src/round": "src/a", "src/cf": ".code-foundry", "src/trees": ".code-foundry/worktrees",
		"src/token": "src/other/daemon.token", "src/others": "src/other/worktrees", "src/app": "src/other",
		".ssh/out": "src/a", "src/gone": "nowhere", "src/loop": "src/loop",
	} {
		if err := os.Symlink(h(target), h(link)); err != nil {
			t.Fatal(err)
		}
	}
	for link, target := range map[string]string{"src/a/hard": ".ssh/id", "src/a/netrc": ".netrc", "src/a/lib.js": "src/lib.js"} {
		if err := os.Link(h(target), h(link)); err != nil {
			t.Fatal(err)
		}
	}
	if err := syscall.Mkfifo(h("src/fifo"), 0o600); err != nil {
		t.Fatal(err)
	}
	all := []string{"/", home, filepath.Dir(home), "/nowhere/x", h("src/a\x00b")}
	err = filepath.WalkDir(home, func(p string, _ os.DirEntry, err error) error {
		all = append(all, p, filepath.Join(p, "none"), filepath.Join(p, "none", "below"), filepath.Join(p, "id"), filepath.Join(p, ".SSH", "id"),
			filepath.Join(p, ".netrc"), filepath.Join(p, ".aws", "credentials"), filepath.Join(p, "b", "c.go"), filepath.Join(p, "daemon.token"))
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	f := newFloor(home, paths.New(h(".code-foundry")), pageRefused)
	n := 0
	for _, backwards := range []bool{false, true} {
		each := f.Sweep()
		for i := range all {
			if backwards {
				i = len(all) - 1 - i
			}
			want := f.Guarded(all[i])
			if want {
				n++
			}
			if got := each(all[i]); got != want {
				t.Errorf("a Sweep says %v of %q, Guarded %v", got, all[i], want)
			}
		}
	}
	if n == 0 || n == 2*len(all) {
		t.Errorf("%d of %d are guarded", n, 2*len(all))
	}
}
