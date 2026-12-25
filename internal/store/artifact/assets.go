package artifact

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
)

// The files beside a page. A version of a page keeps, besides its HTML, the files in the page's
// folder that it loads as it opens (pagerefs.go): <id>/<number>/0/<path below the folder>, so
// that the version's tab, whose preview serves that folder, shows the page as it looked. What
// makes a version is still a change of the page's own file: a change of a stylesheet alone makes
// none.
//
// The page is text that a thread wrote, and the daemon copies as the user, so a file is copied
// only where a page could have it served, and no further:
//
//   - in the page's folder or below it, opened from that folder one name at a time, with no link
//     on the way, in the folder or out of it, whatever is swapped in between a check and the copy;
//   - not a file that a page may not read (Options.Files), and nothing whose name or a folder's
//     starts with a dot (.env, .git) or that has the extension of a key;
//   - a regular file, at most MaxAssets of them and MaxAssetBytes in all, styles and scripts
//     first, then fonts, then images and media, so that what a cap cuts hurts least.
//
// What could not be kept is counted (Version.AssetsMissing), and a version of the page is kept
// whatever happens to the files beside it. Going back to a version sets the page's file alone.

const (
	// MaxAssets is how many files beside a page one version keeps.
	MaxAssets = 200
	// MaxAssetBytes is how many bytes of files beside a page one version keeps.
	MaxAssetBytes = 64 << 20
	// maxPageParse is how much of a page's HTML is read for what it loads.
	maxPageParse = 16 << 20
	// maxSheetParse is how much of a stylesheet or a module is read for what it loads.
	maxSheetParse = 4 << 20
	// maxRefDepth is how far imports are followed from the page: a sheet that imports a sheet
	// that imports ...
	maxRefDepth = 8
	// maxRefs is how many files in the page's folder one version looks for, each once however
	// often it is named; past it, each is missing.
	maxRefs = 4 * MaxAssets
)

// The caps as the code goes by them, which a test lowers.
var (
	assetCap     = MaxAssets
	assetByteCap = int64(MaxAssetBytes)
	pageParseCap = int64(maxPageParse)
	refCap       = maxRefs
)

// Asset is a file beside a page that a version keeps.
type Asset struct {
	// Path is where it is below the page's folder, slash-separated.
	Path   string `json:"path"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}

// keyExts are the extensions of files that hold keys, which no version copies.
var keyExts = []string{".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".gpg", ".asc"}

// errNotBeside: a file that a version does not copy from beside a page.
var errNotBeside = errors.New("not kept beside a page")

// keepAssets keeps beside the page in c the files that it loads, for a version of a: c holds the
// copy of its HTML, which is what is read for them, not the file as it may be by now.
func (s *Store) keepAssets(a *Artifact, c *copied) {
	if a == nil || a.Kind != Page || len(a.Files) != 1 || len(c.files) != 1 || c.files[0].Missing() {
		return
	}
	k := &keeper{
		s: s, base: filepath.Dir(a.Files[0]), kept: filepath.Join(c.dir, "0"), page: c.files[0].Name,
		queued: map[string]bool{}, outside: map[string]bool{}, done: map[fileKey]os.FileInfo{},
	}
	html, err := readAtMost(filepath.Join(k.kept, k.page), pageParseCap)
	if err != nil {
		s.o.Log.Warn("read a page for the files beside it", "artifact", a.ID, "err", err)
		return
	}
	if k.dir, err = openDir(k.base); err != nil {
		k.dir = nil // each file it loads is then missing
	} else {
		defer func() { _ = k.dir.Close() }()
		// The page is kept already: a URL that names it by another spelling is answered by its copy.
		var st unix.Stat_t
		if unix.Fstatat(int(k.dir.Fd()), filepath.Base(a.Files[0]), &st, unix.AT_SYMLINK_NOFOLLOW) == nil {
			if fi, err := os.Lstat(filepath.Join(k.kept, k.page)); err == nil {
				k.done[fileKey{uint64(st.Dev), st.Ino}] = fi
			}
		}
	}
	refs, base := refsOfHTML(html)
	from, scope := baseFolder(base)
	k.add(refs, from, scope, 0)
	k.run()
	if k.failed > 0 {
		s.o.Log.Warn("keep the files beside a page", "artifact", a.ID, "missing", k.missing, "failed", k.failed)
	}
	c.assets, c.assetsMissing = k.assets, k.missing
}

// keeper copies the files beside one page.
type keeper struct {
	s    *Store
	dir  *os.File // the page's folder, opened with no link on the way; nil if it could not be
	base string   // its path
	kept string   // the folder of the copy of the page
	page string   // the page's name

	queue   [refMedia + 1][]pending
	queued  map[string]bool // paths below the folder, once each
	outside map[string]bool // URLs that lead out of it, once each
	looked  int             // of queued, those looked for (refCap)
	// done are the files of the folder kept so far, the page's among them, by what they are and
	// not by name: the disk may not tell "a.css" from "A.css", or "é" written in one way from the
	// other, and then both name one file.
	done map[fileKey]os.FileInfo // what was opened: the copy

	assets  []Asset
	bytes   int64
	missing int
	failed  int // of missing, those that an error kept out, for the log
}

// pending is a file to keep, and how far from the page it was found.
type pending struct {
	path   string
	class  refClass
	syntax refSyntax
	depth  int
}

// add queues the files that refs lead to, which go from the folder from below the page's ("" for
// its own); scope is where that folder is (baseFolder): out of the page's folder, a URL that would
// name a file in it leads out, and on another host it names none.
func (k *keeper) add(refs []rawRef, from string, scope refPlace, depth int) {
	for _, r := range refs {
		p, place := resolveRef(from, r.url)
		switch {
		case place == placeNone || scope == placeNone:
			continue
		case place == placeOutside || scope == placeOutside:
			if key := from + "\x00" + r.url; !k.outside[key] {
				k.outside[key] = true
				k.missing++
			}
			continue
		}
		if p == k.page || k.queued[p] {
			continue
		}
		k.queued[p] = true
		switch {
		case depth > maxRefDepth: // found, and too far to follow
			k.missing++
		case k.looked >= refCap:
			k.missing++
		default:
			k.looked++
			k.queue[r.class] = append(k.queue[r.class], pending{path: p, class: r.class, syntax: r.syntax, depth: depth})
		}
	}
}

// run keeps what is queued, class by class: a stylesheet adds what it loads as it is kept.
func (k *keeper) run() {
	for class := range k.queue {
		for len(k.queue[class]) > 0 {
			p := k.queue[class][0]
			k.queue[class] = k.queue[class][1:]
			k.keep(p)
		}
	}
}

// keep copies the file p beside the copy of the page, and queues what it loads. One that is not
// there is not counted: it does not load beside the page either.
func (k *keeper) keep(p pending) {
	if k.dir == nil {
		k.missing++
		return
	}
	f, err := k.s.openBeside(k.dir, k.base, p.path)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return
	case err != nil:
		k.missing++
		if !errors.Is(err, errNotBeside) {
			k.failed++
		}
		return
	}
	defer func() { _ = f.Close() }()
	fi, err := f.Stat()
	if err != nil {
		k.missing++
		k.failed++
		return
	}
	dst := filepath.Join(k.kept, filepath.FromSlash(p.path))
	key := keyOf(fi)
	if copied, ok := k.done[key]; ok {
		// A file kept already, by another name. If its copy answers to this one too, the URL
		// loads it; if not (a hard link elsewhere in the folder), it is copied again below.
		if at, err := os.Lstat(dst); err == nil && os.SameFile(at, copied) {
			return
		}
	}
	if len(k.assets) >= assetCap || k.bytes+fi.Size() > assetByteCap {
		k.missing++
		return
	}
	sum, size, made, err := keepCopy(f, dst)
	if err == nil && k.bytes+size > assetByteCap { // it grew since the stat
		err = errTooBig
	}
	if err != nil {
		// Only what this call made: something there already is another file's copy, the page's
		// among them.
		if made {
			_ = os.Remove(dst)
		}
		k.missing++
		if !errors.Is(err, errTooBig) {
			k.failed++
		}
		return
	}
	if copied, err := os.Lstat(dst); err == nil {
		k.done[key] = copied
	}
	k.assets = append(k.assets, Asset{Path: p.path, Size: size, SHA256: sum})
	k.bytes += size
	if p.syntax == syntaxNone {
		return
	}
	text, err := readAtMost(dst, maxSheetParse)
	if err != nil {
		return
	}
	from := path.Dir(p.path)
	if from == "." {
		from = ""
	}
	if p.syntax == syntaxCSS {
		k.add(refsOfCSS(text), from, placeInside, p.depth+1)
	} else {
		k.add(refsOfModule(text), from, placeInside, p.depth+1)
	}
}

// errTooBig: a file that grew past the cap between its stat and its copy.
var errTooBig = errors.New("past the cap of bytes")

// fileKey is what a file is, whatever names it: its device and inode.
type fileKey struct{ dev, ino uint64 }

func keyOf(fi os.FileInfo) fileKey {
	st, ok := fi.Sys().(*syscall.Stat_t)
	if !ok {
		return fileKey{}
	}
	return fileKey{uint64(st.Dev), st.Ino} // Dev is an int32 on darwin
}

// keepCopy copies what f holds to a new read-only file at dst, its folders made as needed, and
// gives the digest and size of the copy. made is whether this call made dst, which is then the
// caller's to remove on an error: one that was there already, it leaves alone.
func keepCopy(f *os.File, dst string) (sum string, size int64, made bool, err error) {
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return "", 0, false, diskErr(err)
	}
	// Both refuse a dst that is there already, whatever its spelling.
	cloned, err := cloneTo(f, dst)
	if err != nil {
		return "", 0, false, diskErr(err)
	}
	if !cloned {
		if made, err := copyNew(f, dst); err != nil {
			return "", 0, made, diskErr(err)
		}
	}
	// A clone has the mode of its file, which may be one that cannot be read.
	if err := os.Chmod(dst, 0o600); err != nil {
		return "", 0, true, err
	}
	if sum, size, err = digest(dst); err != nil {
		return "", 0, true, err
	}
	return sum, size, true, os.Chmod(dst, 0o444)
}

// copyNew is copyTo, and whether it made dst.
func copyNew(f *os.File, dst string) (bool, error) {
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return false, err
	}
	if _, err := io.Copy(out, io.NewSectionReader(f, 0, 1<<62)); err != nil {
		_ = out.Close()
		return true, err
	}
	if err := out.Sync(); err != nil {
		_ = out.Close()
		return true, err
	}
	return true, out.Close()
}

// readAtMost is up to n bytes of the file at p.
func readAtMost(p string, n int64) ([]byte, error) {
	f, err := os.Open(p)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	return io.ReadAll(io.LimitReader(f, n))
}

// openBeside opens the file at rel (slash-separated, cleaned, below the folder) in the page's
// folder dir, at base: errNotBeside for one that no version copies, fs.ErrNotExist for nothing.
// Each name is opened from the one before it and none may be a link, so nothing swapped in leads
// anywhere else.
func (s *Store) openBeside(dir *os.File, base, rel string) (*os.File, error) {
	names := strings.Split(rel, "/")
	for _, n := range names {
		if n == "" || n == "." || n == ".." || strings.HasPrefix(n, ".") {
			return nil, fmt.Errorf("%w: %s", errNotBeside, rel)
		}
	}
	if slices.Contains(keyExts, strings.ToLower(path.Ext(rel))) {
		return nil, fmt.Errorf("%w: %s", errNotBeside, rel)
	}
	abs := filepath.Join(base, filepath.FromSlash(rel))
	if err := s.mayRead(abs); err != nil {
		return nil, fmt.Errorf("%w: %w", errNotBeside, err)
	}
	if s.checked != nil {
		s.checked(rel)
	}
	cur := int(dir.Fd())
	var opened []int
	defer func() {
		for _, fd := range opened {
			_ = unix.Close(fd)
		}
	}()
	for i, n := range names {
		flags := unix.O_RDONLY | unix.O_NOFOLLOW | unix.O_CLOEXEC
		if i < len(names)-1 {
			flags |= unix.O_DIRECTORY
		} else {
			flags |= unix.O_NONBLOCK // a FIFO does not hold the open
		}
		fd, err := noEINTR(func() (int, error) { return unix.Openat(cur, n, flags, 0) })
		if err != nil {
			return nil, besideErr(cur, n, rel, err)
		}
		if i == len(names)-1 {
			f := os.NewFile(uintptr(fd), abs)
			fi, err := f.Stat()
			if err == nil && !fi.Mode().IsRegular() {
				err = fmt.Errorf("%w: %s is no file", errNotBeside, rel)
			}
			if err == nil && s.o.Files != nil {
				// By the path the system has for what was opened, in case the folder moved.
				if cerr := s.o.Files.CheckOpen(f, abs); cerr != nil {
					err = fmt.Errorf("%w: %w", errNotBeside, cerr)
				}
			}
			if err != nil {
				_ = f.Close()
				return nil, err
			}
			return f, nil
		}
		opened = append(opened, fd)
		cur = fd
	}
	return nil, fs.ErrNotExist
}

// besideErr is the error of opening name in the folder at fd for rel: fs.ErrNotExist for
// nothing there, errNotBeside for a link.
func besideErr(fd int, name, rel string, err error) error {
	if errors.Is(err, unix.ENOENT) {
		return fs.ErrNotExist
	}
	var st unix.Stat_t
	if serr := unix.Fstatat(fd, name, &st, unix.AT_SYMLINK_NOFOLLOW); serr == nil && st.Mode&unix.S_IFMT == unix.S_IFLNK {
		return fmt.Errorf("%w: %s, or a folder on the way to it, is a link", errNotBeside, rel)
	}
	if errors.Is(err, unix.ENOTDIR) {
		return fs.ErrNotExist
	}
	return fmt.Errorf("open %s: %w", rel, err)
}

// noEINTR is open, again if a signal cut it short.
func noEINTR(open func() (int, error)) (int, error) {
	for {
		fd, err := open()
		if !errors.Is(err, syscall.EINTR) {
			return fd, err
		}
	}
}

// checkBeside refuses version v of the artifact id unless the folder of its file 0 holds that file
// and the files beside it that it kept, each as it was kept, and nothing else: the version's tab
// serves that folder. Files are matched by what they are, not by name, as the disk may spell a
// name otherwise than the version has it.
func (s *Store) checkBeside(id string, v *Version) error {
	if len(v.Files) != 1 {
		return nil
	}
	dir := filepath.Join(s.versionDir(id, v.Number), "0")
	tampered := func(what string) error {
		return fmt.Errorf("%w: version %d of artifact %s: %s", ErrTampered, v.Number, id, what)
	}
	want := map[fileKey]Asset{}
	for _, a := range v.Assets {
		fi, err := os.Lstat(filepath.Join(dir, filepath.FromSlash(a.Path)))
		switch {
		case errors.Is(err, fs.ErrNotExist):
			return tampered(a.Path + " is gone")
		case err != nil:
			return tampered(err.Error())
		case !fi.Mode().IsRegular():
			return tampered(a.Path + " is no file")
		}
		key := keyOf(fi)
		if _, twice := want[key]; twice {
			return tampered(a.Path + " is kept twice")
		}
		want[key] = a
	}
	var page fileKey
	if fi, err := os.Lstat(filepath.Join(dir, v.Files[0].Name)); err == nil {
		page = keyOf(fi) // checkKeptFile
	}
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return tampered(err.Error())
		}
		rel, _ := filepath.Rel(dir, p)
		rel = filepath.ToSlash(rel)
		switch {
		case d.IsDir():
			return nil
		case !d.Type().IsRegular():
			return tampered(rel + " is no file")
		}
		fi, err := d.Info()
		if err != nil {
			return tampered(err.Error())
		}
		key := keyOf(fi)
		if key == page {
			return nil
		}
		a, ok := want[key]
		if !ok {
			return tampered(rel + " was not kept")
		}
		delete(want, key)
		sum, size, err := digest(p)
		if err != nil || sum != a.SHA256 || size != a.Size {
			return tampered(rel + " is not what was kept")
		}
		return nil
	})
	if err != nil {
		return err
	}
	for _, a := range want {
		return tampered(a.Path + " is gone")
	}
	return nil
}

// besideNow are the files beside a's page that version v kept and that differ now from what it
// kept, or are gone: going back sets the page's file alone, so those may make it look different.
func (s *Store) besideNow(a *Artifact, v *Version) []string {
	if len(v.Assets) == 0 || len(a.Files) != 1 {
		return nil
	}
	base := filepath.Dir(a.Files[0])
	dir, err := openDir(base)
	var out []string
	for _, as := range v.Assets {
		if err != nil {
			out = append(out, as.Path)
			continue
		}
		f, ferr := s.openBeside(dir, base, as.Path)
		if ferr != nil {
			out = append(out, as.Path)
			continue
		}
		sum, size, derr := digestOf(f)
		_ = f.Close()
		if derr != nil || sum != as.SHA256 || size != as.Size {
			out = append(out, as.Path)
		}
	}
	if err == nil {
		_ = dir.Close()
	}
	return out
}
