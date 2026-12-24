package artifact

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
)

// Deleting is what deleting an artifact deletes, and what it leaves.
type Deleting struct {
	// Files are its files in the artifacts folder, the app's own: they go.
	Files []string
	// Left are its files elsewhere, such as in a checkout: they are the user's, and stay.
	Left []string
	// Versions is how many versions go.
	Versions int
}

// Deleting says what Delete would do.
func (s *Store) Deleting(id string) (Deleting, error) {
	a, err := s.Get(id)
	if err != nil {
		return Deleting{}, err
	}
	return s.deleting(a), nil
}

func (s *Store) deleting(a *Artifact) Deleting {
	out := Deleting{Versions: len(a.Versions)}
	others := s.Snapshot().Artifacts
	for _, f := range a.Files {
		shared := slices.ContainsFunc(others, func(o *Artifact) bool { return o.ID != a.ID && slices.Contains(o.Files, f) })
		if s.inRoot(f) && !shared {
			out.Files = append(out.Files, f)
		} else {
			out.Left = append(out.Left, f)
		}
	}
	return out
}

// Delete deletes the artifact: its record, its versions, and its files in the artifacts folder,
// whichever threads link it. A file elsewhere stays. The folders of threads that are gone go too
// once no artifact is left in them.
func (s *Store) Delete(ctx context.Context, id string) (Deleting, error) {
	s.vmu.Lock()
	defer s.vmu.Unlock()
	var out Deleting
	err := s.change(ctx, func(d *draft) error {
		a := d.recs[id]
		if a == nil {
			return unknown(id)
		}
		out = s.deleting(a)
		d.drop(id)
		return nil
	})
	if err != nil {
		return Deleting{}, err
	}
	delete(s.seen, id)
	s.emu.Lock()
	delete(s.edits, id)
	s.emu.Unlock()
	for _, f := range out.Files {
		// Not followed: a link where the file was goes, and what it leads to stays.
		if err := os.Remove(f); err != nil && !errors.Is(err, fs.ErrNotExist) {
			s.o.Log.Warn("delete an artifact's file", "artifact", id, "path", f, "err", err)
		}
	}
	if s.o.Root != "" {
		if err := os.RemoveAll(filepath.Join(s.o.Root, id)); err != nil { // its own folder, if it was given one
			s.o.Log.Warn("delete an artifact's folder", "artifact", id, "err", err)
		}
	}
	s.removeFolders()
	return out, nil
}
