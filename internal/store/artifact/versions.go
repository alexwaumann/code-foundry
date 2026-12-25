package artifact

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"syscall"
	"time"
)

// Versions. From the first save on, the files of an artifact are copied at the end of each turn
// that changed them, into the versions folder (Options.Versions): <id>/<number>/<position>/<name>,
// read-only. Threads are given no way to write there (--add-dir names the artifacts folder only),
// and a copy whose files are not what was kept, by size and digest, is not used.
//
// A version is noticed by comparing: the files' digests with those of the current version. A
// stat of each file that is the same as at the last look saves reading them again.
//
// Copies are clones where the volume can (APFS), so an unchanged part costs no room, and the
// digest is of the copy, so it says what was kept even if the file changed while it was copied.

// MaxVersions are kept of each artifact, the latest, and the current one besides.
const MaxVersions = 10

// ErrTampered: a kept version is not what was kept. It is not used.
var ErrTampered = errors.New("changed since it was kept")

// Version is a copy of the artifact's files at one moment.
type Version struct {
	// Number is never given twice for one artifact.
	Number    int
	CreatedAt time.Time
	// Size is the bytes of all its files, not those beside a page (Assets).
	Size int64
	// ThreadID is the thread whose turn made it, "" for none: a change outside any turn, or the
	// file as it was when it was saved.
	ThreadID string
	// Files are one for each of the artifact's files, in the same order.
	Files []VersionFile
	// Assets are the files beside a page that it keeps, which the page loads (assets.go).
	Assets []Asset
	// AssetsMissing is how many files that the page loads it could not keep: past a cap, above
	// the page's folder, refused, or failed.
	AssetsMissing int
}

// VersionFile is one file of a version.
type VersionFile struct {
	Name string      `json:"name"`
	Size int64       `json:"size"`
	Mode fs.FileMode `json:"mode"`
	// SHA256 is the hex digest of its contents, "" for a file that was not there.
	SHA256 string `json:"sha256"`
}

// Missing reports whether the file was not there.
func (f VersionFile) Missing() bool { return f.SHA256 == "" }

// keptModes are the bits of a file's mode that a version keeps and gives back.
const keptModes = fs.ModePerm | fs.ModeSetuid | fs.ModeSetgid | fs.ModeSticky

// holds reports whether the version has the same contents as files, position by position.
func (v *Version) holds(files []VersionFile) bool {
	return v != nil && slices.EqualFunc(v.Files, files, func(a, b VersionFile) bool { return a.SHA256 == b.SHA256 })
}

// noneThere reports whether none of files was there.
func noneThere(files []VersionFile) bool {
	return !slices.ContainsFunc(files, func(f VersionFile) bool { return !f.Missing() })
}

// known reports whether a version of a holds files.
func (a *Artifact) known(files []VersionFile) bool {
	return slices.ContainsFunc(a.Versions, func(v Version) bool { return v.holds(files) })
}

// knownFile reports whether a version of a has the digest sum as its file i.
func (a *Artifact) knownFile(i int, sum string) bool {
	return slices.ContainsFunc(a.Versions, func(v Version) bool { return i < len(v.Files) && v.Files[i].SHA256 == sum })
}

// keepDir is the folder of an artifact's versions.
func (s *Store) keepDir(id string) string { return filepath.Join(s.o.Versions, id) }

func (s *Store) versionDir(id string, n int) string {
	return filepath.Join(s.keepDir(id), strconv.Itoa(n))
}

// KeptFile is where file i of version n of the artifact id is kept.
func (s *Store) KeptFile(id string, n, i int) (string, error) {
	a, err := s.Get(id)
	if err != nil {
		return "", err
	}
	v := a.Version(n)
	if v == nil {
		return "", fmt.Errorf("%w: artifact %s has no version %d%s", ErrNotFound, id, n, versionsHint(a))
	}
	if i < 0 || i >= len(v.Files) || v.Files[i].Missing() {
		return "", fmt.Errorf("%w: version %d of artifact %s has no file %d", ErrNotFound, n, id, i)
	}
	// A copy that something changed is no version to show, nor one beside which is a file it did
	// not keep: the version's tab serves the folder.
	if err := s.checkKeptFile(id, v, i); err != nil {
		return "", err
	}
	if i == 0 {
		if err := s.checkBeside(id, v); err != nil {
			return "", err
		}
	}
	return filepath.Join(s.versionDir(id, n), strconv.Itoa(i), v.Files[i].Name), nil
}

// versionsHint says which versions there are, for an error about one that is not.
func versionsHint(a *Artifact) string {
	if len(a.Versions) == 0 {
		return ": it has none, since it was never saved"
	}
	n := make([]string, len(a.Versions))
	for i, v := range a.Versions {
		n[i] = strconv.Itoa(v.Number)
	}
	return fmt.Sprintf(" (it has %s)", joinNumbers(n))
}

func joinNumbers(n []string) string {
	if len(n) == 1 {
		return n[0]
	}
	out := ""
	for i, s := range n {
		switch {
		case i == 0:
		case i == len(n)-1:
			out += " and "
		default:
			out += ", "
		}
		out += s
	}
	return out
}

// statSig is what changes when a file's contents may have.
type statSig struct {
	dev, ino     uint64
	size         int64
	mtime, ctime int64
}

// seen is what the files of an artifact were at the last look: their stats, and the digests of
// what they held.
type seen struct {
	sigs  []statSig
	files []VersionFile
}

// copied is a copy of the artifact's files that is being made, in a folder of its own in its
// versions folder, until it becomes a version (commit) or is thrown away (discard).
type copied struct {
	dir   string
	files []VersionFile
	sigs  []statSig
	size  int64
	// newest is the latest time that one of the files was written.
	newest time.Time
	// assets and assetsMissing are the files beside a page that were kept with it (keepAssets).
	assets        []Asset
	assetsMissing int
}

// newPrefix starts the name of a copy's folder until it is a version.
const newPrefix = ".new-"

func (c *copied) discard() {
	if c != nil {
		_ = removeTree(c.dir)
	}
}

// copyFiles copies the files at paths into a new folder of the artifact id. One that is not there
// is noted as missing. A link anywhere on the way to one, a file that a page may not read, and one
// that is no regular file are errors, and nothing is left behind.
func (s *Store) copyFiles(id string, paths []string) (_ *copied, err error) {
	if s.o.Versions == "" {
		return nil, errors.New("artifact: this daemon keeps no versions")
	}
	root := s.keepDir(id)
	if err := os.MkdirAll(root, 0o700); err != nil {
		return nil, fmt.Errorf("artifact: versions folder: %w", diskErr(err))
	}
	dir, err := os.MkdirTemp(root, newPrefix)
	if err != nil {
		return nil, fmt.Errorf("artifact: versions folder: %w", diskErr(err))
	}
	c := &copied{dir: dir}
	defer func() {
		if err != nil {
			c.discard()
		}
	}()
	for i, p := range paths {
		sub := filepath.Join(dir, strconv.Itoa(i))
		if err := os.Mkdir(sub, 0o700); err != nil {
			return nil, diskErr(err)
		}
		f, sig, at, err := s.copyOne(p, filepath.Join(sub, filepath.Base(p)))
		if err != nil {
			return nil, err
		}
		c.files, c.sigs = append(c.files, f), append(c.sigs, sig)
		c.size += f.Size
		if at.After(c.newest) {
			c.newest = at
		}
	}
	return c, nil
}

// copyOne copies the file at src to dst, and hashes the copy. A file that is not there is a
// VersionFile without a digest.
func (s *Store) copyOne(src, dst string) (VersionFile, statSig, time.Time, error) {
	out := VersionFile{Name: filepath.Base(src)}
	if err := s.mayRead(src); err != nil {
		return out, statSig{}, time.Time{}, err
	}
	f, err := openNoLink(src)
	switch {
	case errors.Is(err, fs.ErrNotExist), errors.Is(err, syscall.ENOTDIR):
		return out, statSig{}, time.Time{}, nil
	case errors.Is(err, syscall.ELOOP):
		return out, statSig{}, time.Time{}, linkErr(src)
	case err != nil:
		return out, statSig{}, time.Time{}, fmt.Errorf("artifact: read %s: %w", src, diskErr(err))
	}
	defer func() { _ = f.Close() }()
	fi, err := f.Stat()
	if err != nil {
		return out, statSig{}, time.Time{}, fmt.Errorf("artifact: read %s: %w", src, err)
	}
	if !fi.Mode().IsRegular() {
		return out, statSig{}, time.Time{}, fmt.Errorf("%w: %s is not a file any more", ErrInvalidArgument, src)
	}
	sig := sigOf(fi) // before the copy: a write after it makes the next look copy again
	cloned, err := cloneTo(f, dst)
	if err != nil {
		return out, statSig{}, time.Time{}, fmt.Errorf("artifact: keep %s: %w", src, diskErr(err))
	}
	if !cloned {
		if err := copyTo(f, dst); err != nil {
			return out, statSig{}, time.Time{}, fmt.Errorf("artifact: keep %s: %w", src, diskErr(err))
		}
	}
	// A clone has the mode of its file, which may be one that cannot be read.
	if err := os.Chmod(dst, 0o600); err != nil {
		return out, statSig{}, time.Time{}, err
	}
	sum, size, err := digest(dst)
	if err != nil {
		return out, statSig{}, time.Time{}, err
	}
	if err := os.Chmod(dst, 0o444); err != nil {
		return out, statSig{}, time.Time{}, err
	}
	out.Size, out.Mode, out.SHA256 = size, fi.Mode()&keptModes, sum
	return out, sig, fi.ModTime(), nil
}

// copyTo writes what f holds into a new file at dst, and syncs it.
func copyTo(f *os.File, dst string) error {
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, io.NewSectionReader(f, 0, 1<<62)); err != nil {
		_ = out.Close()
		return err
	}
	if err := out.Sync(); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}

// digest is the hex SHA-256 of the file at path and its size.
func digest(path string) (string, int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer func() { _ = f.Close() }()
	return digestOf(f)
}

func digestOf(r io.Reader) (string, int64, error) {
	h := sha256.New()
	n, err := io.Copy(h, r)
	if err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), n, nil
}

// mayRead refuses a file that a page may not read (Options.Files): the daemon reads no more for
// an artifact than a thread could have had it read anyway.
func (s *Store) mayRead(path string) error {
	r := s.o.Files
	if r == nil {
		return nil
	}
	if r.Refused(path) {
		return fmt.Errorf("%w: %s is in a protected folder (Code Foundry's own data, credentials or ~/Library)", ErrGuarded, path)
	}
	if !r.Roots.Allows(path) {
		return fmt.Errorf("%w: %s is outside your home directory and the temp folders", ErrInvalidArgument, path)
	}
	return nil
}

func linkErr(path string) error {
	return fmt.Errorf("%w: %s, or a folder on the way to it, is a link now: Code Foundry reads and writes an artifact's file only where it was",
		ErrInvalidArgument, path)
}

// ErrDiskFull: the disk is full. Nothing was changed.
var ErrDiskFull = errors.New("the disk is full")

// diskErr is err, marked ErrDiskFull for a full disk.
func diskErr(err error) error {
	if errors.Is(err, syscall.ENOSPC) || errors.Is(err, syscall.EDQUOT) {
		return fmt.Errorf("%w: %w", ErrDiskFull, err)
	}
	return err
}

// commit makes c version n of the artifact id: its folder gets the number, and it and what is in
// it become read-only.
func (s *Store) commit(c *copied, id string, n int) error {
	dir := s.versionDir(id, n)
	if err := removeTree(dir); err != nil { // one that a crash left before its row was written
		return err
	}
	if err := os.Rename(c.dir, dir); err != nil {
		return fmt.Errorf("artifact: keep version %d of %s: %w", n, id, diskErr(err))
	}
	c.dir = dir
	return filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || !d.IsDir() {
			return err
		}
		// Before what is in it is visited, which reads the folder and needs no write. Its files
		// are read-only already (copyOne).
		_ = os.Chmod(p, 0o555)
		return nil
	})
}

// removeTree removes dir and what is in it, the read-only folders of versions too.
func removeTree(dir string) error {
	_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err == nil && d.IsDir() {
			_ = os.Chmod(p, 0o700)
		}
		return nil
	})
	if err := os.RemoveAll(dir); err != nil {
		return fmt.Errorf("artifact: remove %s: %w", dir, err)
	}
	return nil
}

// checkKept refuses version v of the artifact id unless each of its files is as it was kept: a
// regular file with the size and digest of then.
func (s *Store) checkKept(id string, v *Version) error {
	for i, f := range v.Files {
		if f.Missing() {
			continue
		}
		if err := s.checkKeptFile(id, v, i); err != nil {
			return err
		}
	}
	return nil
}

// checkKeptFile is checkKept for file i of v alone.
func (s *Store) checkKeptFile(id string, v *Version, i int) error {
	f := v.Files[i]
	p := filepath.Join(s.versionDir(id, v.Number), strconv.Itoa(i), f.Name)
	k, err := openNoLink(p)
	if err != nil {
		return fmt.Errorf("%w: version %d of artifact %s: %s cannot be read: %w", ErrTampered, v.Number, id, f.Name, err)
	}
	fi, err := k.Stat()
	if err == nil && !fi.Mode().IsRegular() {
		err = errors.New("not a file")
	}
	var sum string
	var size int64
	if err == nil {
		sum, size, err = digestOf(k)
	}
	_ = k.Close()
	if err != nil || sum != f.SHA256 || size != f.Size {
		return fmt.Errorf("%w: version %d of artifact %s: %s is not what was kept", ErrTampered, v.Number, id, f.Name)
	}
	return nil
}

// stats are the stats of the files at paths, nil for one that is not there or is a link.
func stats(paths []string) []statSig {
	out := make([]statSig, len(paths))
	for i, p := range paths {
		if fi, err := os.Lstat(p); err == nil && fi.Mode().IsRegular() {
			out[i] = sigOf(fi)
		}
	}
	return out
}

// unchanged reports whether a's files are what its current version holds, by their stats at the
// last look. Without a stat to go by, they may have changed.
func (s *Store) unchanged(a *Artifact) bool {
	last, ok := s.seen[a.ID]
	return ok && slices.Equal(last.sigs, stats(a.Files)) && a.Version(a.Current).holds(last.files) &&
		!slices.Contains(last.sigs, statSig{})
}

// see notes what a's files are now.
func (s *Store) see(id string, c *copied) {
	s.seen[id] = seen{sigs: c.sigs, files: c.files}
}

// addVersion makes the copy c a version of the artifact id, made by the thread by, and drops the
// oldest past MaxVersions. It is the current one, unless going is the version that Restore is
// putting in: then it is kept beside the current one, and going stays too (prune). also, if set,
// changes the record in the same step. It returns the number given.
func (s *Store) addVersion(ctx context.Context, id string, c *copied, by string, going int, also func(*Artifact)) (int, error) {
	s.keepAssets(s.Snapshot().Get(id), c)
	var n int
	var gone []int
	committed := false
	err := s.change(ctx, func(d *draft) error {
		a := d.edit(id)
		if a == nil {
			return unknown(id)
		}
		n = a.lastVersion + 1
		if err := s.commit(c, id, n); err != nil {
			return err
		}
		committed = true
		a.lastVersion = n
		a.Versions = append(a.Versions, Version{Number: n, CreatedAt: d.now, Size: c.size, ThreadID: by, Files: c.files,
			Assets: c.assets, AssetsMissing: c.assetsMissing})
		if going == 0 || a.Current == 0 {
			a.Current = n
		}
		a.UpdatedAt = d.now
		if also != nil {
			also(a)
		}
		gone = prune(a, going)
		return nil
	})
	if err != nil {
		if committed {
			_ = removeTree(s.versionDir(id, n))
		}
		return 0, err
	}
	for _, g := range gone {
		if err := removeTree(s.versionDir(id, g)); err != nil {
			s.o.Log.Warn("remove an artifact's old version", "artifact", id, "version", g, "err", err)
		}
	}
	return n, nil
}

// prune drops the versions of a past the latest MaxVersions, and gives their numbers. The current
// one stays, and so does going, the one that Restore is putting in: it becomes current once it is
// in the files. One that stops being current that way is dropped only by the next version made,
// so that one can go back to it until then.
func prune(a *Artifact, going int) []int {
	if len(a.Versions) <= MaxVersions {
		return nil
	}
	var gone []int
	keep := a.Versions[len(a.Versions)-MaxVersions:]
	a.Versions = slices.DeleteFunc(slices.Clone(a.Versions), func(v Version) bool {
		if v.Number == a.Current || v.Number == going || slices.ContainsFunc(keep, func(k Version) bool { return k.Number == v.Number }) {
			return false
		}
		gone = append(gone, v.Number)
		return true
	})
	return gone
}

// keepNow keeps a's files as they are as a new version made by the thread by, unless a version
// that is current holds them already, or none of them is there. also changes the record in the
// same step, a version or not. It returns the number made, 0 for none.
func (s *Store) keepNow(ctx context.Context, a *Artifact, by string, also func(*Artifact)) (int, error) {
	c, err := s.copyFiles(a.ID, a.Files)
	if err != nil {
		return 0, err
	}
	if a.Version(a.Current).holds(c.files) || noneThere(c.files) {
		s.see(a.ID, c)
		c.discard()
		if also == nil {
			return 0, nil
		}
		return 0, s.change(ctx, func(d *draft) error {
			rec := d.edit(a.ID)
			if rec == nil {
				return unknown(a.ID)
			}
			also(rec)
			return nil
		})
	}
	n, err := s.addVersion(ctx, a.ID, c, by, 0, also)
	if err == nil {
		s.see(a.ID, c)
	}
	return n, err
}

// madeBy is the thread that made what a's files hold now: one whose turn edited them and has not
// ended, as in a save in the middle of a turn, else the maker.
func (s *Store) madeBy(a *Artifact) string {
	if by, _ := s.otherEditor(a.ID, ""); by != "" {
		return by
	}
	return maker(a)
}

// maker is the thread that made what a's files hold, as far as the links say: the last that
// attached or edited it, "" for none.
func maker(a *Artifact) string {
	var by Link
	for _, l := range a.Links {
		if (l.Source == Attached || l.Source == Edited) && !l.LinkedAt.Before(by.LinkedAt) {
			by = l
		}
	}
	return by.ThreadID
}

// Save puts the artifact in the library, or with saved false takes it out. Saving keeps its files
// as a version if they differ from the current one: the first save makes version 1. Taken out, it
// keeps its versions, and goes with the last thread that links it. One that no thread links goes
// at once.
func (s *Store) Save(ctx context.Context, id string, saved bool) (*Artifact, error) {
	s.vmu.Lock()
	defer s.vmu.Unlock()
	a, err := s.Get(id)
	if err != nil {
		return nil, err
	}
	if !saved {
		err := s.change(ctx, func(d *draft) error {
			rec := d.edit(id)
			if rec == nil || !rec.Saved {
				return nil
			}
			rec.Saved, rec.UpdatedAt = false, d.now
			d.release(id)
			return nil
		})
		if err != nil {
			return nil, err
		}
		s.removeFolders()
		if s.Snapshot().Get(id) == nil {
			out := a.clone() // no thread links it: it is gone
			out.Saved = false
			return out, nil
		}
		return s.Get(id)
	}
	if _, err := s.keepNow(ctx, a, s.madeBy(a), func(rec *Artifact) {
		if !rec.Saved {
			rec.Saved, rec.UpdatedAt = true, s.o.Now().Round(0).Truncate(time.Millisecond)
		}
	}); err != nil {
		return nil, err
	}
	return s.Get(id)
}

// Adopt is the artifact that the file at path is, made one without a thread if it is none yet,
// for the user's save of a file. Images are one each.
func (s *Store) Adopt(ctx context.Context, path string) (*Artifact, error) {
	if found := s.Find(path); len(found) > 0 {
		return found[0], nil
	}
	kind, err := KindOf([]string{path})
	if err != nil {
		return nil, err
	}
	files, err := s.onDisk(kind, []string{path})
	if err != nil {
		return nil, err
	}
	title := titleOf(kind, files)
	var id string
	err = s.change(ctx, func(d *draft) error {
		if a, _ := d.at(kind, "", files); a != nil {
			id = a.ID
			return nil
		}
		a := &Artifact{ID: newID(), Kind: kind, Files: files, FileTitle: title, CreatedAt: d.now, UpdatedAt: d.now}
		d.put(a)
		id = a.ID
		return nil
	})
	if err != nil {
		return nil, err
	}
	return s.Get(id)
}

// TurnEnded is told that a thread's turn ended. Each artifact that has versions and that the
// thread links or edited gets a new one if its files changed. A change that another thread's edit
// made while that one is still in a turn is left to that one's end. One made before this turn
// began, by a script or by hand, is a version without a thread.
func (s *Store) TurnEnded(threadID string) {
	t, known := s.o.Thread(threadID)
	s.vmu.Lock()
	defer s.vmu.Unlock()
	edited := s.takeEdits(threadID)
	for _, a := range s.Snapshot().Artifacts {
		if !a.Versioned() || !a.LinkedBy(threadID) && !edited[a.ID] || s.unchanged(a) {
			continue
		}
		c, err := s.copyFiles(a.ID, a.Files)
		if err != nil {
			s.o.Log.Warn("keep a version of an artifact", "artifact", a.ID, "thread", threadID, "err", err)
			continue
		}
		if a.Version(a.Current).holds(c.files) || noneThere(c.files) {
			s.see(a.ID, c)
			c.discard()
			continue
		}
		other, working := s.otherEditor(a.ID, threadID)
		if working {
			c.discard() // its turn's end makes it, and looks again
			continue
		}
		by := ""
		switch {
		case edited[a.ID]:
			by = threadID
		case other != "":
			by = other
			s.dropEdit(a.ID, other)
		case known && !c.newest.Before(t.TurnStartedAt):
			by = threadID
		}
		if _, err := s.addVersion(context.Background(), a.ID, c, by, 0, nil); err != nil {
			c.discard()
			s.o.Log.Warn("keep a version of an artifact", "artifact", a.ID, "thread", threadID, "err", err)
			continue
		}
		s.see(a.ID, c)
	}
}

// noteEdit notes that thread's Claude wrote a file of the artifact id in its turn.
func (s *Store) noteEdit(id, thread string) {
	s.emu.Lock()
	defer s.emu.Unlock()
	if s.edits[id] == nil {
		s.edits[id] = map[string]bool{}
	}
	s.edits[id][thread] = true
}

// takeEdits are the artifacts that thread edited in the turn that ended, which it no longer has.
func (s *Store) takeEdits(thread string) map[string]bool {
	s.emu.Lock()
	defer s.emu.Unlock()
	out := map[string]bool{}
	for id, by := range s.edits {
		if by[thread] {
			out[id] = true
			delete(by, thread)
		}
	}
	return out
}

func (s *Store) dropEdit(id, thread string) {
	s.emu.Lock()
	defer s.emu.Unlock()
	delete(s.edits[id], thread)
}

// otherEditor is a thread besides not that edited the artifact id in its turn, and whether one
// of those is in a turn still.
func (s *Store) otherEditor(id, not string) (thread string, working bool) {
	s.emu.Lock()
	defer s.emu.Unlock()
	for by := range s.edits[id] {
		if by == not {
			continue
		}
		if t, ok := s.o.Thread(by); ok && t.InTurn {
			return by, true
		}
		thread = by
	}
	return thread, false
}

// working are the threads that link a and are in a turn now.
func (s *Store) working(a *Artifact) []string {
	var out []string
	for _, l := range a.Threads() {
		if t, ok := s.o.Thread(l.ThreadID); ok && t.InTurn {
			out = append(out, l.ThreadID)
		}
	}
	return out
}
