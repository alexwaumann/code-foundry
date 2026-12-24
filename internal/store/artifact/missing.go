package artifact

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/fsx"
)

// A saved artifact outlives its threads and its checkout. When one of its files is gone:
//
//   - in the artifacts folder, the app's own, the current version is written back;
//   - in a folder that is still there, such as a checkout on another branch, the file stays gone:
//     the folder is the user's, and the artifact shows its current version;
//   - where the folder is gone too, a removed checkout, the current version is written to a folder
//     of the artifact's own in the artifacts folder, named by its id, and that is its file from
//     then on.
//
// Before a checkout is removed, the saved artifacts in it are kept as they are, so that what was
// written since the last turn is in a version too (CheckoutRemoving).

// CheckFiles writes back the files of saved artifacts that are gone, as above.
func (s *Store) CheckFiles(ctx context.Context) {
	if s.o.Root == "" || s.o.Versions == "" {
		return
	}
	s.vmu.Lock()
	defer s.vmu.Unlock()
	for _, a := range s.Snapshot().Artifacts {
		if !a.Saved || a.Current == 0 {
			continue
		}
		if err := s.checkFiles(ctx, a); err != nil {
			s.o.Log.Warn("write back a saved artifact's file", "artifact", a.ID, "err", err)
		}
	}
}

func (s *Store) checkFiles(ctx context.Context, a *Artifact) error {
	v := a.Version(a.Current)
	if v == nil || len(v.Files) != len(a.Files) {
		return nil
	}
	moved := map[int]string{}
	for i, path := range a.Files {
		if v.Files[i].Missing() {
			continue
		}
		if _, err := os.Lstat(path); !errors.Is(err, fs.ErrNotExist) {
			continue // there, or something there that is not ours to replace
		}
		dir := filepath.Dir(path)
		switch _, err := os.Lstat(dir); {
		case s.inRoot(path):
		case err == nil:
			continue // the user's folder: the file stays gone
		case !errors.Is(err, fs.ErrNotExist):
			continue
		default:
			dir = filepath.Join(s.o.Root, a.ID)
		}
		if err := s.checkKept(a.ID, v); err != nil {
			return err
		}
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return diskErr(err)
		}
		to, err := s.writeBack(a.ID, v, i, dir)
		if err != nil {
			return err
		}
		if to != path {
			moved[i] = to
		}
		s.o.Log.Info("wrote back a saved artifact's file that was gone", "artifact", a.ID, "path", to)
	}
	if len(moved) == 0 {
		return nil
	}
	return s.change(ctx, func(d *draft) error {
		rec := d.edit(a.ID)
		if rec == nil {
			return nil
		}
		for i, to := range moved {
			if i < len(rec.Files) {
				rec.Files[i] = to
			}
		}
		rec.UpdatedAt = d.now
		return nil
	})
}

// writeBack writes file i of version v into dir, where nothing may be, under the name it had, or
// one beside it if that is taken. It gives the path, with links resolved.
func (s *Store) writeBack(id string, v *Version, i int, dir string) (string, error) {
	real, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return "", err
	}
	real = fsx.OnDiskPath(real)
	d, err := openDir(real)
	if err != nil {
		return "", err
	}
	defer func() { _ = d.Close() }()
	name := v.Files[i].Name
	p := &place{i: i, path: filepath.Join(real, name), dir: d, name: name, mode: v.Files[i].Mode & keptModes, gid: -1}
	if p.mode&0o600 == 0 {
		p.mode |= 0o600
	}
	if err := s.stage(p, id, v); err != nil {
		return "", err
	}
	defer func() {
		if p.staged {
			_ = removeIn(d, p.tmp)
		}
	}()
	ext := filepath.Ext(name)
	for n := 1; ; n++ {
		err := placeIn(d, p.tmp, p.name)
		if err == nil {
			p.staged = false
			return filepath.Join(real, p.name), nil
		}
		if !errors.Is(err, fs.ErrExist) || n > 99 {
			return "", fmt.Errorf("artifact: write back %s: %w", name, diskErr(err))
		}
		p.name = fmt.Sprintf("%s %d%s", name[:len(name)-len(ext)], n+1, ext)
	}
}

// inRoot reports whether path is in the artifacts folder.
func (s *Store) inRoot(path string) bool {
	if s.o.Root == "" {
		return false
	}
	root, err := filepath.EvalSymlinks(s.o.Root)
	if err != nil {
		return false
	}
	return fsx.Within(fsx.OnDiskPath(root), path)
}

// CheckoutRemoving keeps the files of the saved artifacts in the checkout at dir as a version,
// right before it is removed, if they changed since their current version.
func (s *Store) CheckoutRemoving(dir string) {
	if s.o.Versions == "" {
		return
	}
	in := inFolder(dir)
	s.vmu.Lock()
	defer s.vmu.Unlock()
	for _, a := range s.Snapshot().Artifacts {
		if !a.Saved || !in(a) {
			continue
		}
		by, _ := s.otherEditor(a.ID, "") // its turn has not ended; else by nobody that is known
		if _, err := s.keepNow(context.Background(), a, by, nil); err != nil {
			s.o.Log.Warn("keep a saved artifact before its checkout is removed", "artifact", a.ID, "dir", dir, "err", err)
		}
	}
}

var versionName = regexp.MustCompile(`^[1-9][0-9]*$`)

// sweepVersions removes from the versions folder what no record has: the versions of artifacts
// that are gone, copies that a stop left half made, and versions dropped before a stop. Only what
// has a name that the store gives is looked at: an artifact's id, a version's number, a copy's
// ".new-" (copyFiles).
func (s *Store) sweepVersions() {
	if s.o.Versions == "" {
		return
	}
	entries, err := os.ReadDir(s.o.Versions)
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			s.o.Log.Warn("read the versions folder", "dir", s.o.Versions, "err", err)
		}
		return
	}
	snap := s.Snapshot()
	for _, e := range entries {
		if !idName.MatchString(e.Name()) {
			continue
		}
		a := snap.Get(e.Name())
		dir := filepath.Join(s.o.Versions, e.Name())
		if a == nil {
			if err := removeTree(dir); err != nil {
				s.o.Log.Warn("remove the versions of an artifact that is gone", "dir", dir, "err", err)
			}
			continue
		}
		kept, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, k := range kept {
			n, _ := strconv.Atoi(k.Name())
			ours := versionName.MatchString(k.Name()) || strings.HasPrefix(k.Name(), newPrefix)
			if !ours || a.Version(n) != nil {
				continue
			}
			if err := removeTree(filepath.Join(dir, k.Name())); err != nil {
				s.o.Log.Warn("remove a version that is gone", "dir", dir, "name", k.Name(), "err", err)
			}
		}
	}
}
