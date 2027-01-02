// Package held keeps a folder that a change took away until the change's undo ends, in a place
// of the app's own in its home (paths.Held). The undo renames the folder back from there, and the
// end of the undo moves it on to the Trash.
//
// The undo does not take the folder back out of the Trash itself: macOS keeps the user's Trash
// from the app (a listing of ~/.Trash is refused), so a rename out of it may be refused too, after
// the question that the undo let go. The place is in the home, as the folders it takes are (a
// workspace's managed dir, a project the app made), so taking one is a plain rename on one volume.
//
// Each folder it takes gets a folder of its own there, named at random, and keeps its own name
// inside it, so that it reaches the Trash as itself. A held folder is never deleted: where the
// Trash refuses it, it stays where it is, and the next try is the next start's Sweep.
package held

import (
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
)

// Place is the app's place for held folders.
type Place struct {
	// Dir is the place (paths.Held). It is made on first use.
	Dir string
	// Trash moves a folder to the Trash and says where it went (trash.Move).
	Trash func(path string) (string, error)
	Log   *slog.Logger
}

// Take moves the folder at path into the place and says where it is held. On an error nothing
// has moved.
func (p Place) Take(path string) (string, error) {
	if err := os.MkdirAll(p.Dir, 0o700); err != nil {
		return "", fmt.Errorf("held: the app's place for held folders: %w", err)
	}
	slot, err := os.MkdirTemp(p.Dir, "")
	if err != nil {
		return "", fmt.Errorf("held: the app's place for held folders: %w", err)
	}
	to := filepath.Join(slot, filepath.Base(filepath.Clean(path)))
	if err := os.Rename(path, to); err != nil {
		_ = os.Remove(slot)
		return "", fmt.Errorf("held: %s could not be put aside: %w", path, err)
	}
	return to, nil
}

// Holds reports whether the place holds a folder at held: one that Take answered and that is
// still there.
func (p Place) Holds(held string) bool {
	if !p.inside(held) {
		return false
	}
	fi, err := os.Lstat(held)
	return err == nil && fi.IsDir()
}

// Back puts the held folder back at path. It is refused where the place does not hold it, or
// where something is at path. The folder that held it stays, empty, so that a caller whose own
// step then fails can move it back to held: Release takes it once the caller is done.
func (p Place) Back(held, path string) error {
	if !p.Holds(held) {
		return fmt.Errorf("held: the folder is no longer where the app kept it for the undo")
	}
	if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("held: something is at %s", path)
	}
	if err := os.Rename(held, path); err != nil {
		return fmt.Errorf("held: the folder could not come back to %s: %w", path, err)
	}
	return nil
}

// Release moves the held folder on to the Trash, once no undo will put it back. One that is gone
// already (put back, or released before) only has the empty folder that held it taken, so
// Release is safe to run twice. Where the Trash refuses it, it stays where it is, and the
// refusal is logged.
func (p Place) Release(held string) {
	if !p.inside(held) {
		p.Log.Warn("held: not a folder of the app's place, so it stays", "path", held)
		return
	}
	if _, err := os.Lstat(held); errors.Is(err, os.ErrNotExist) {
		_ = os.Remove(filepath.Dir(held))
		return
	}
	went, err := p.Trash(held)
	if err != nil {
		p.Log.Warn("held: a folder could not go to the Trash, so it stays where the app kept it", "path", held, "err", err)
		return
	}
	_ = os.Remove(filepath.Dir(held))
	p.Log.Info("held: a folder went to the Trash", "path", held, "trash", went)
}

// Sweep releases each held folder that keep does not name: one whose undo no longer holds it,
// such as after a crash between the steps of a change. It runs at the start, once the undos are
// settled.
func (p Place) Sweep(keep func(held string) bool) {
	slots, err := os.ReadDir(p.Dir)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			p.Log.Warn("held: the app's place for held folders could not be read", "dir", p.Dir, "err", err)
		}
		return
	}
	for _, s := range slots {
		slot := filepath.Join(p.Dir, s.Name())
		if !s.IsDir() {
			continue
		}
		in, err := os.ReadDir(slot)
		if err != nil {
			p.Log.Warn("held: a folder of the app's place could not be read", "dir", slot, "err", err)
			continue
		}
		if len(in) == 0 {
			_ = os.Remove(slot)
		}
		for _, e := range in {
			if held := filepath.Join(slot, e.Name()); !keep(held) {
				p.Release(held)
			}
		}
	}
}

// inside reports whether held is where Take puts a folder: one level inside a folder of the place.
func (p Place) inside(held string) bool {
	held = filepath.Clean(held)
	return p.Dir != "" && filepath.Dir(filepath.Dir(held)) == filepath.Clean(p.Dir)
}
