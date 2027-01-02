package held

import (
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
)

// place is a Place in a temporary home, with a Trash of its own that refuses while refuse is set.
func place(t *testing.T, refuse *bool) (Place, string) {
	t.Helper()
	home := t.TempDir()
	bin := filepath.Join(home, "trash")
	if err := os.Mkdir(bin, 0o700); err != nil {
		t.Fatal(err)
	}
	move := func(path string) (string, error) {
		if refuse != nil && *refuse {
			return "", errors.New("the Trash said no")
		}
		to := filepath.Join(bin, filepath.Base(path))
		return to, os.Rename(path, to)
	}
	return Place{Dir: filepath.Join(home, "held"), Trash: move, Log: slog.New(slog.NewTextHandler(io.Discard, nil))}, home
}

func folder(t *testing.T, path, note string) {
	t.Helper()
	if err := os.MkdirAll(path, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(path, "CLAUDE.md"), []byte(note), 0o600); err != nil {
		t.Fatal(err)
	}
}

func there(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

// A folder taken and put back is where it was, with what was in it, and the place keeps nothing.
func TestTakeAndBack(t *testing.T) {
	p, home := place(t, nil)
	dir := filepath.Join(home, "workspaces", "w-1")
	folder(t, dir, "notes")
	held, err := p.Take(dir)
	if err != nil {
		t.Fatal(err)
	}
	if there(dir) || !p.Holds(held) || filepath.Base(held) != "w-1" {
		t.Fatalf("taken to %s: still there %v, held %v", held, there(dir), p.Holds(held))
	}
	if err := p.Back(held, dir); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "CLAUDE.md")); err != nil || string(b) != "notes" {
		t.Errorf("back: %q, %v", b, err)
	}
	// Its caller could still move it back, until it releases what held it.
	if err := os.Rename(dir, held); err != nil {
		t.Fatalf("moved back to where it was held: %v", err)
	}
	if err := p.Back(held, dir); err != nil {
		t.Fatal(err)
	}
	p.Release(held)
	if !there(dir) {
		t.Fatal("released after it came back, and the folder went")
	}
	if left, _ := os.ReadDir(p.Dir); len(left) != 0 {
		t.Errorf("the place keeps %v", left)
	}
	if err := p.Back(held, dir); err == nil {
		t.Error("put back twice")
	}
}

// Back refuses where something is in the folder's place, and leaves the held one.
func TestBackRefusesAFolderInItsPlace(t *testing.T) {
	p, home := place(t, nil)
	dir := filepath.Join(home, "w-1")
	folder(t, dir, "old")
	held, err := p.Take(dir)
	if err != nil {
		t.Fatal(err)
	}
	folder(t, dir, "new")
	if err := p.Back(held, dir); err == nil {
		t.Fatal("put back over another folder")
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "CLAUDE.md")); string(b) != "new" || !p.Holds(held) {
		t.Errorf("the new one has %q, held %v", b, p.Holds(held))
	}
	if p.Holds(dir) || p.Back(dir, filepath.Join(home, "x")) == nil {
		t.Error("a folder outside the place is held")
	}
}

// Release moves the held folder to the Trash, is safe twice, and leaves it where the Trash says no.
func TestRelease(t *testing.T) {
	refuse := true
	p, home := place(t, &refuse)
	dir := filepath.Join(home, "w-1")
	folder(t, dir, "notes")
	held, err := p.Take(dir)
	if err != nil {
		t.Fatal(err)
	}
	p.Release(held)
	if !p.Holds(held) {
		t.Fatal("the Trash said no, and the folder went")
	}
	refuse = false
	p.Release(held)
	if p.Holds(held) || !there(filepath.Join(home, "trash", "w-1", "CLAUDE.md")) {
		t.Fatal("not in the Trash")
	}
	p.Release(held) // twice: nothing
	if left, _ := os.ReadDir(p.Dir); len(left) != 0 {
		t.Errorf("the place keeps %v", left)
	}
	outside := filepath.Join(home, "w-2")
	folder(t, outside, "x")
	p.Release(outside)
	if !there(outside) {
		t.Error("a folder outside the place went to the Trash")
	}
}

// Sweep releases what no undo names, keeps the rest, and drops empty folders of the place.
func TestSweep(t *testing.T) {
	p, home := place(t, nil)
	var held []string
	for _, n := range []string{"w-1", "w-2"} {
		dir := filepath.Join(home, n)
		folder(t, dir, n)
		h, err := p.Take(dir)
		if err != nil {
			t.Fatal(err)
		}
		held = append(held, h)
	}
	empty := filepath.Join(p.Dir, "empty")
	if err := os.Mkdir(empty, 0o700); err != nil {
		t.Fatal(err)
	}
	p.Sweep(func(h string) bool { return h == held[0] })
	if !p.Holds(held[0]) || p.Holds(held[1]) || there(empty) {
		t.Errorf("kept %v, swept %v, empty %v", p.Holds(held[0]), !p.Holds(held[1]), there(empty))
	}
	if !there(filepath.Join(home, "trash", "w-2")) {
		t.Error("the swept one is not in the Trash")
	}
	(Place{Dir: filepath.Join(home, "none"), Log: p.Log}).Sweep(func(string) bool { return false }) // no place yet: nothing
}
