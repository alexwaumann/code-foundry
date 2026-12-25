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
	// maxRefs is how many URLs one version looks at, in all its files.
	maxRefs = 4 * MaxAssets
)

// The caps as the code goes by them, which a test lowers.
var (
	assetCap     = MaxAssets
	assetByteCap = int64(MaxAssetBytes)
	pageParseCap = int64(maxPageParse)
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
		queued: map[string]bool{}, outside: map[string]bool{},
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
	}
	k.add(refsOfHTML(html), "", 0)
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
	looked  int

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

// add queues the files that refs lead to, found in the file at from below the folder ("" for the
// page).
func (k *keeper) add(refs []rawRef, from string, depth int) {
	for _, r := range refs {
		if k.looked >= maxRefs {
			return
		}
		k.looked++
		p, place := resolveRef(from, r.url)
		switch place {
		case placeOutside:
			if key := from + "\x00" + r.url; !k.outside[key] {
				k.outside[key] = true
				k.missing++
			}
		case placeInside:
			if p == k.page || k.queued[p] {
				continue
			}
			k.queued[p] = true
			if depth > maxRefDepth { // found, and too far to follow
				k.missing++
				continue
			}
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
	if err != nil || len(k.assets) >= assetCap || k.bytes+fi.Size() > assetByteCap {
		k.missing++
		return
	}
	dst := filepath.Join(k.kept, filepath.FromSlash(p.path))
	sum, size, err := keepCopy(f, dst)
	if err == nil && k.bytes+size > assetByteCap { // it grew since the stat
		err = os.Remove(dst)
		if err == nil {
			k.missing++
			return
		}
	}
	if err != nil {
		_ = os.Remove(dst)
		k.missing++
		k.failed++
		return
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
		k.add(refsOfCSS(text), from, p.depth+1)
	} else {
		k.add(refsOfModule(text), from, p.depth+1)
	}
}

// keepCopy copies what f holds to a new read-only file at dst, its folders made as needed, and
// gives the digest and size of the copy.
func keepCopy(f *os.File, dst string) (string, int64, error) {
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return "", 0, diskErr(err)
	}
	cloned, err := cloneTo(f, dst)
	if err != nil {
		return "", 0, diskErr(err)
	}
	if !cloned {
		if err := copyTo(f, dst); err != nil {
			return "", 0, diskErr(err)
		}
	}
	// A clone has the mode of its file, which may be one that cannot be read.
	if err := os.Chmod(dst, 0o600); err != nil {
		return "", 0, err
	}
	sum, size, err := digest(dst)
	if err != nil {
		return "", 0, err
	}
	return sum, size, os.Chmod(dst, 0o444)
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
// serves that folder.
func (s *Store) checkBeside(id string, v *Version) error {
	if len(v.Files) != 1 {
		return nil
	}
	want := map[string]Asset{}
	for _, a := range v.Assets {
		want[a.Path] = a
	}
	dir := filepath.Join(s.versionDir(id, v.Number), "0")
	tampered := func(what string) error {
		return fmt.Errorf("%w: version %d of artifact %s: %s", ErrTampered, v.Number, id, what)
	}
	return filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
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
		case rel == v.Files[0].Name:
			return nil // checkKeptFile
		}
		a, ok := want[rel]
		if !ok {
			return tampered(rel + " was not kept")
		}
		delete(want, rel)
		sum, size, err := digest(p)
		if err != nil || sum != a.SHA256 || size != a.Size {
			return tampered(rel + " is not what was kept")
		}
		return nil
	})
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
