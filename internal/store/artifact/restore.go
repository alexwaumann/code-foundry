package artifact

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"syscall"

	"golang.org/x/sys/unix"
)

// Going back to an earlier version writes it to the artifact's files, which a person or an agent
// may have written a moment before. Nothing of theirs may be lost, so:
//
//  1. What the files hold is copied first, and kept as a version unless one holds it already.
//  2. Every check comes before the first change: the version is what was kept; each file's folder
//     opens with no link on the way; where each file was is a file that may be written, or
//     nothing. A link there, a read-only or locked file change nothing.
//  3. The version is written beside each file, with its mode and group, and synced.
//  4. A row in artifact_swaps names those files, so that a start after a crash finishes the work.
//  5. Each is swapped with its file at once (RENAME_SWAP): nobody sees neither. One that fails
//     swaps back the others.
//  6. What was swapped out is read: a write that landed after step 1 is kept as a version too.
//     Then the files beside are removed, and the row.
//
// A file beside is removed only while it holds the version as it was written, or once what it
// holds is known to be in a version. Any other stays, and the row with it, so that the next start
// keeps what it holds: a full disk at 6, a file that cannot be read, a swap back that failed, a
// write that came in between a swap and its swap back. A full disk at 1 or 3 changes nothing.
//
// The version that goes in is kept through each version made on the way, however old it is, and
// the one that was current stays until the next version is made (prune).

// Restored is what Restore did.
type Restored struct {
	Artifact *Artifact
	// Kept are the versions made of what would otherwise be gone: what the files held before, and
	// what was written to one of them while the version went in.
	Kept []int
	// Working are the threads that link it and are in a turn now: what they read of its files is
	// not what these hold any more.
	Working []string
	// Left are the files that the version has none of, which stay as they are.
	Left []string
	// Beside are the files beside a page that the version kept and that differ now from what it
	// kept, or are gone (below the page's folder). Going back does not set them: the page may
	// look different from the version for them.
	Beside []string
	// BesideMissing is how many files that the page loads the version could not keep.
	BesideMissing int
}

// errStopped is what Restore returns where a test stopped it as a crash would.
var errStopped = errors.New("stopped")

// stop reports whether a test stops Restore after step, as a crash would: nothing is cleaned up.
func (s *Store) stop(step string) bool { return s.stopAt != nil && s.stopAt(step) }

// failed is the error that a test makes Restore's step for file i give, as a disk would.
func (s *Store) failed(step string, i int) error {
	if s.failAt == nil {
		return nil
	}
	return s.failAt(step + " " + strconv.Itoa(i))
}

// tempPrefix starts the name of a file written beside an artifact's file.
const tempPrefix = ".cf-version-"

// asideSuffix ends the name, after a file's beside it, of what the file held while a volume that
// cannot swap moves it (swapByRenames).
const asideSuffix = ".was"

// place is one file of the artifact as Restore changes it.
type place struct {
	i    int
	path string
	dir  *os.File
	name string
	// was is what is there: nil for nothing.
	was *unix.Stat_t
	// mode and gid are what the file written there gets.
	mode fs.FileMode
	gid  int
	tmp  string
	// sum is the digest of what is written beside: the version's file.
	sum string
	// staged: the file beside may be removed, since it holds nothing that would be lost: the
	// version as written, or what came out of the file once that is in a version. done: it was
	// swapped in (swapped), or put where nothing was.
	staged, done, swapped bool
}

func (p *place) tmpPath() string { return filepath.Join(filepath.Dir(p.path), p.tmp) }

// Restore makes version n of the artifact current and writes it to its files. A file that the
// version has none of stays as it is.
func (s *Store) Restore(ctx context.Context, id string, n int) (Restored, error) {
	s.vmu.Lock()
	defer s.vmu.Unlock()
	a, err := s.Get(id)
	if err != nil {
		return Restored{}, err
	}
	v := a.Version(n)
	switch {
	case v == nil:
		return Restored{}, fmt.Errorf("%w: artifact %s has no version %d%s", ErrNotFound, id, n, versionsHint(a))
	case len(v.Files) != len(a.Files):
		return Restored{}, fmt.Errorf("%w: version %d has %d files, and artifact %s has %d now: it cannot be put back",
			ErrInvalidArgument, n, len(v.Files), id, len(a.Files))
	}
	if err := s.checkKept(id, v); err != nil {
		return Restored{}, err
	}
	// 1. What the files hold now.
	var out Restored
	c, err := s.copyFiles(id, a.Files)
	if err != nil {
		return out, err
	}
	present := c.files
	if a.known(present) || noneThere(present) {
		c.discard()
	} else {
		by, _ := s.otherEditor(id, "")
		k, err := s.addVersion(ctx, id, c, by, n, nil)
		if err != nil {
			c.discard()
			return out, err
		}
		out.Kept = append(out.Kept, k)
	}
	if a, err = s.Get(id); err != nil {
		return out, err
	}
	// 2. Every check.
	places, err := s.places(a, v)
	defer closePlaces(places)
	if err != nil {
		return out, err
	}
	// 3. The version beside each file.
	for _, p := range places {
		if err := s.stage(p, a.ID, v); err != nil {
			s.unstage(places)
			return out, err
		}
	}
	// 4. The row that a start after a crash reads.
	row, err := s.journal(ctx, a.ID, n, places)
	if err != nil {
		s.unstage(places)
		return out, err
	}
	if s.stop("staged") {
		return out, errStopped
	}
	// 5. In.
	delete(s.seen, a.ID)
	if held, err := s.swapAll(places); err != nil {
		s.unstage(places)
		if len(held) > 0 {
			return out, fmt.Errorf("%w; what the files held stays in %v until the next start keeps it", err, held)
		}
		s.unjournal(row)
		return out, err
	}
	if s.stop("swapped") {
		return out, errStopped
	}
	// 6. What came out.
	kept, keepErr := s.keepSwappedOut(ctx, a, n, places, present)
	out.Kept = append(out.Kept, kept...)
	err = s.change(ctx, func(d *draft) error {
		rec := d.edit(a.ID)
		if rec == nil {
			return unknown(a.ID)
		}
		if rec.Version(n) == nil { // prune keeps it: never a current version that is none
			return fmt.Errorf("artifact: version %d of %s went while it was put back", n, a.ID)
		}
		rec.Current, rec.UpdatedAt = n, d.now
		rec.FileTitle = titleOf(rec.Kind, rec.Files)
		return nil
	})
	s.unstage(places) // not those that hold what could not be kept
	if err != nil {
		return out, err
	}
	if keepErr != nil {
		return out, keepErr // the row stays, for the next start
	}
	s.unjournal(row)
	for _, p := range places {
		if p.dir == nil {
			out.Left = append(out.Left, p.path)
		}
	}
	if out.Artifact, err = s.Get(a.ID); err != nil {
		return out, err
	}
	out.Working = s.working(out.Artifact)
	out.Beside, out.BesideMissing = s.besideNow(out.Artifact, v), v.AssetsMissing
	return out, nil
}

// places opens the folder of each of a's files that v has, and checks what is there.
func (s *Store) places(a *Artifact, v *Version) ([]*place, error) {
	out := make([]*place, len(a.Files))
	for i, path := range a.Files {
		p := &place{i: i, path: path, name: filepath.Base(path)}
		out[i] = p
		if v.Files[i].Missing() {
			continue
		}
		if err := s.mayRead(path); err != nil {
			return out, err
		}
		dir, err := openDir(filepath.Dir(path))
		switch {
		case errors.Is(err, syscall.ELOOP):
			return out, linkErr(path)
		case errors.Is(err, fs.ErrNotExist), errors.Is(err, syscall.ENOTDIR):
			return out, fmt.Errorf("%w: the folder of %s is gone", ErrNotFound, path)
		case err != nil:
			return out, fmt.Errorf("artifact: %s: %w", path, err)
		}
		p.dir = dir
		if p.was, err = lstatIn(dir, p.name); err != nil {
			return out, err
		}
		p.mode, p.gid = v.Files[i].Mode&keptModes, -1
		if p.mode&0o600 == 0 { // a version of a file nobody could write is written back to be edited
			p.mode |= 0o600
		}
		switch w := p.was; {
		case w == nil:
		case w.Mode&syscall.S_IFMT == syscall.S_IFLNK:
			return out, linkErr(path)
		case w.Mode&syscall.S_IFMT != syscall.S_IFREG:
			return out, fmt.Errorf("%w: %s is not a file any more", ErrInvalidArgument, path)
		case w.Mode&0o200 == 0:
			return out, fmt.Errorf("%w: %s is read-only: Code Foundry does not write over it", ErrInvalidArgument, path)
		case locked(w):
			return out, fmt.Errorf("%w: %s is locked: unlock it in Finder's Get Info", ErrInvalidArgument, path)
		default:
			p.mode, p.gid = fs.FileMode(w.Mode&0o777), int(w.Gid)
			if w.Mode&syscall.S_ISUID != 0 {
				p.mode |= fs.ModeSetuid
			}
			if w.Mode&syscall.S_ISGID != 0 {
				p.mode |= fs.ModeSetgid
			}
			if w.Mode&syscall.S_ISVTX != 0 {
				p.mode |= fs.ModeSticky
			}
		}
	}
	return out, nil
}

func closePlaces(places []*place) {
	for _, p := range places {
		if p != nil && p.dir != nil {
			_ = p.dir.Close()
		}
	}
}

// stage writes file p.i of version v beside p's file, with p's mode and group, and syncs it.
func (s *Store) stage(p *place, id string, v *Version) error {
	if p.dir == nil {
		return nil
	}
	var b [8]byte
	_, _ = rand.Read(b[:])
	p.tmp = tempPrefix + hex.EncodeToString(b[:])
	p.sum = v.Files[p.i].SHA256
	kept, err := openNoLink(filepath.Join(s.versionDir(id, v.Number), strconv.Itoa(p.i), v.Files[p.i].Name))
	if err != nil {
		return fmt.Errorf("%w: version %d of artifact %s cannot be read: %w", ErrTampered, v.Number, id, err)
	}
	defer func() { _ = kept.Close() }()
	f, err := createIn(p.dir, p.tmp)
	if err != nil {
		return fmt.Errorf("artifact: write beside %s: %w", p.path, diskErr(err))
	}
	p.staged = true
	mode := p.mode
	if p.gid >= 0 {
		// A new file takes its folder's group. One that cannot be given the file's own loses
		// its group's access rather than widening it.
		if fi, err := f.Stat(); err == nil {
			if st, ok := fi.Sys().(*syscall.Stat_t); ok && int(st.Gid) != p.gid && f.Chown(-1, p.gid) != nil {
				mode &^= 0o070 | fs.ModeSetgid
			}
		}
	}
	err = f.Chmod(mode.Perm())
	if err == nil {
		_, err = io.Copy(f, kept)
	}
	if err == nil && mode != mode.Perm() { // a write clears setuid and setgid
		err = f.Chmod(mode)
	}
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return fmt.Errorf("artifact: write beside %s: %w", p.path, diskErr(err))
	}
	return nil
}

// unstage removes the files beside that hold nothing that would otherwise be lost (place.staged).
func (s *Store) unstage(places []*place) {
	for _, p := range places {
		if p != nil && p.dir != nil && p.staged {
			if err := removeIn(p.dir, p.tmp); err != nil {
				s.o.Log.Warn("remove a file written beside an artifact's", "path", p.tmpPath(), "err", err)
			}
			p.staged = false
		}
	}
}

// swapAll swaps each file beside in, or puts it where nothing is. One that fails swaps the others
// back. held are the files beside that may hold what one of the artifact's files held, which stay
// for the row to finish: what a swap back that failed left, a write that came in between a swap
// and its swap back, and what a swap by renames that was cut short moved aside.
func (s *Store) swapAll(places []*place) (held []string, err error) {
	for _, p := range places {
		if p.dir == nil {
			continue
		}
		err = s.failed("swap", p.i)
		switch {
		case err != nil:
		case p.was != nil:
			err = swapIn(p.dir, p.tmp, p.name)
			p.swapped = err == nil
		default:
			if err = placeIn(p.dir, p.tmp, p.name); errors.Is(err, fs.ErrExist) {
				err = swapIn(p.dir, p.tmp, p.name) // a file came meanwhile: it is kept below
				p.swapped = err == nil
			}
		}
		if err != nil {
			break
		}
		p.done, p.staged = true, false // beside is what the file held, or nothing
	}
	if err == nil {
		return nil, nil
	}
	for _, p := range slices.Backward(places) {
		if !p.done {
			continue
		}
		back := s.failed("swap back", p.i)
		if back == nil && p.swapped {
			back = swapIn(p.dir, p.tmp, p.name)
		} else if back == nil {
			back = placeIn(p.dir, p.name, p.tmp)
		}
		if back == nil {
			sum, rerr := sumIn(p.dir, p.tmp)
			p.staged = rerr == nil && sum == p.sum
		}
	}
	for _, p := range places {
		if p.dir == nil {
			continue
		}
		if !p.staged && existsIn(p.dir, p.tmp) {
			held = append(held, p.tmpPath())
		}
		if existsIn(p.dir, p.tmp+asideSuffix) {
			held = append(held, p.tmpPath()+asideSuffix)
		}
	}
	return held, fmt.Errorf("artifact: put the version in place: %w", diskErr(err))
}

// keepSwappedOut keeps as a version what came out of a's files, where that is not what present
// held or a version has: a write that landed between the copy and the swap. A file beside may be
// removed once what it holds is known to be in a version; one that cannot be read stays.
func (s *Store) keepSwappedOut(ctx context.Context, a *Artifact, n int, places []*place, present []VersionFile) ([]int, error) {
	from := map[int]string{}
	var errs []error
	for _, p := range places {
		if !p.swapped {
			continue
		}
		switch sum, err := sumIn(p.dir, p.tmp); {
		case err != nil:
			errs = append(errs, fmt.Errorf("artifact: read what was in %s, which stays in %s until the next start keeps it: %w",
				p.path, p.tmpPath(), err))
		case sum == present[p.i].SHA256 || a.knownFile(p.i, sum):
			p.staged = true
		default:
			from[p.i] = p.tmpPath()
		}
	}
	if len(from) == 0 {
		return nil, errors.Join(errs...)
	}
	k, err := s.keepMixed(ctx, a, from, n)
	if err != nil {
		errs = append(errs, fmt.Errorf("the version is in place, but what was written meanwhile could not be kept as a version, and stays in %v until the next start keeps it: %w",
			slices.Sorted(maps.Values(from)), err))
		return nil, errors.Join(errs...)
	}
	for _, p := range places {
		if _, ok := from[p.i]; ok {
			p.staged = true
		}
	}
	return []int{k}, errors.Join(errs...)
}

// sumIn is the digest of the file called name in dir.
func sumIn(dir *os.File, name string) (string, error) {
	f, err := openIn(dir, name)
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	sum, _, err := digestOf(f)
	return sum, err
}

// existsIn reports whether something may be called name in dir: what cannot be looked at may be.
func existsIn(dir *os.File, name string) bool {
	st, err := lstatIn(dir, name)
	return st != nil || err != nil
}

// keepMixed keeps a's files as a version, with file i taken from from[i] in place of a's own, while
// Restore puts version going in.
func (s *Store) keepMixed(ctx context.Context, a *Artifact, from map[int]string, going int) (int, error) {
	paths := slices.Clone(a.Files)
	for i, p := range from {
		if i < len(paths) {
			paths[i] = p
		}
	}
	c, err := s.copyFiles(a.ID, paths)
	if err != nil {
		return 0, err
	}
	for i := range c.files {
		c.files[i].Name = filepath.Base(a.Files[i]) // not the name of the file beside
	}
	if err := renameKept(c, a.Files, paths); err != nil {
		c.discard()
		return 0, err
	}
	by, _ := s.otherEditor(a.ID, "")
	n, err := s.addVersion(ctx, a.ID, c, by, going, nil)
	if err != nil {
		c.discard()
	}
	return n, err
}

// renameKept gives the copies in c that were made from another file the name of the artifact's.
func renameKept(c *copied, files, from []string) error {
	for i := range files {
		if files[i] == from[i] {
			continue
		}
		sub := filepath.Join(c.dir, strconv.Itoa(i))
		old := filepath.Join(sub, filepath.Base(from[i]))
		if _, err := os.Lstat(old); errors.Is(err, fs.ErrNotExist) {
			continue // it was not there
		}
		if err := os.Rename(old, filepath.Join(sub, filepath.Base(files[i]))); err != nil {
			return err
		}
	}
	return nil
}

// journal writes the row that names the files beside, before any is swapped in.
func (s *Store) journal(ctx context.Context, id string, n int, places []*place) (int64, error) {
	temps := make([]string, len(places))
	for i, p := range places {
		if p.dir != nil {
			temps[i] = p.tmpPath()
		}
	}
	b, err := json.Marshal(temps)
	if err != nil {
		return 0, err
	}
	res, err := s.o.DB.ExecContext(context.WithoutCancel(ctx), `INSERT INTO artifact_swaps (artifact_id, number, temps, started_at) VALUES (?, ?, ?, ?)`,
		id, n, string(b), s.o.Now().UnixMilli())
	if err != nil {
		return 0, fmt.Errorf("artifact: note the change of %s: %w", id, err)
	}
	return res.LastInsertId()
}

func (s *Store) unjournal(row int64) {
	if _, err := s.o.DB.Exec(`DELETE FROM artifact_swaps WHERE id = ?`, row); err != nil {
		s.o.Log.Warn("remove the note of an artifact's change", "row", row, "err", err)
	}
}

// recoverSwaps finishes what a stop in the middle of Restore left: what a file beside holds is
// kept as a version unless one has it, then the file is removed. The version that was going in
// is current if the files hold it.
func (s *Store) recoverSwaps(ctx context.Context) {
	type row struct {
		id     int64
		art    string
		number int
		temps  []string
	}
	var rows []row
	err := query(ctx, s.o.DB, `SELECT id, artifact_id, number, temps FROM artifact_swaps ORDER BY id`, func(r *sql.Rows) error {
		var x row
		var temps string
		if err := r.Scan(&x.id, &x.art, &x.number, &temps); err != nil {
			return err
		}
		if err := json.Unmarshal([]byte(temps), &x.temps); err != nil {
			return err
		}
		rows = append(rows, x)
		return nil
	})
	if err != nil {
		s.o.Log.Warn("read the notes of artifacts' changes", "err", err)
		return
	}
	for _, x := range rows {
		if err := s.recoverSwap(ctx, x.art, x.number, x.temps); err != nil {
			s.o.Log.Warn("finish a change of an artifact that a stop cut short", "artifact", x.art, "err", err)
			continue
		}
		s.unjournal(x.id)
	}
}

func (s *Store) recoverSwap(ctx context.Context, id string, n int, temps []string) error {
	a := s.Snapshot().Get(id)
	if a == nil {
		// Deleted since: the files beside are the user's to look at.
		return fmt.Errorf("artifact %s is gone; left %v", id, temps)
	}
	from := map[int]string{}
	var there []string
	type beside struct {
		i    int
		path string
	}
	var look []beside
	for i, t := range temps {
		if t == "" || i >= len(a.Files) || filepath.Dir(t) != filepath.Dir(a.Files[i]) || !hasTempName(t) {
			continue
		}
		look = append(look, beside{i, t})
		// Moved aside by a swap of renames that a stop cut short: back where it was if nothing
		// took its place, else kept below like what a swap took out.
		switch back, err := putBack(t+asideSuffix, a.Files[i]); {
		case err != nil:
			return err
		case !back:
			look = append(look, beside{i, t + asideSuffix})
		}
	}
	for _, b := range look {
		i, t := b.i, b.path
		f, err := openNoLink(t)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		fi, err := f.Stat()
		var sum string
		if err == nil && fi.Mode().IsRegular() {
			sum, _, err = digestOf(f)
		}
		_ = f.Close()
		if err != nil {
			return err
		}
		there = append(there, t)
		if sum != "" && !a.knownFile(i, sum) {
			from[i] = t
		}
	}
	if len(from) > 0 {
		if _, err := s.keepMixed(ctx, a, from, n); err != nil {
			return err
		}
	}
	for _, t := range there {
		if err := os.Remove(t); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	a = s.Snapshot().Get(id)
	if v := a.Version(n); v != nil && a.Current != n {
		if c, err := s.copyFiles(id, a.Files); err == nil {
			holds := v.holds(c.files)
			c.discard()
			if holds {
				return s.change(ctx, func(d *draft) error {
					if rec := d.edit(id); rec != nil {
						rec.Current, rec.UpdatedAt = n, d.now
					}
					return nil
				})
			}
		}
	}
	return nil
}

// putBack renames aside to path if aside is there and nothing is at path. back is false while aside
// is there.
func putBack(aside, path string) (back bool, err error) {
	if _, err := os.Lstat(aside); errors.Is(err, fs.ErrNotExist) {
		return true, nil
	}
	dir, err := openDir(filepath.Dir(path))
	if err != nil {
		return false, err
	}
	defer func() { _ = dir.Close() }()
	switch err := placeIn(dir, filepath.Base(aside), filepath.Base(path)); {
	case err == nil:
		return true, nil
	case errors.Is(err, fs.ErrExist):
		return false, nil
	default:
		return false, err
	}
}

// hasTempName reports whether path is a file that Restore wrote beside another.
func hasTempName(path string) bool {
	name := filepath.Base(path)
	return len(name) == len(tempPrefix)+16 && name[:len(tempPrefix)] == tempPrefix
}
