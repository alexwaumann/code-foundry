package upgrade

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/pagestorage"
)

// settleTrust writes into each page's trust record what older versions kept apart from it, the
// last time anything reads that. Until 1.0.0 the page store worked a page's trust out from those
// at each read, in this order (olderTrust):
//
//   - the user refused the page access (page_consent, or "bridge" in its record): not trusted;
//   - it has a record, or lies in a thread's own folder in the pages folder: trusted;
//   - the user allowed it access: trusted, by the user;
//   - a thread's agent wrote it (a page_owners row from before records): trusted.
//
// A row of a thread goes with the thread, so an agent's write is written down only for a page
// that is there: one on a branch that is not checked out would have lost it with its thread.
// Where it cannot be known, the stricter answer stands, and the user can trust it again.
//
// A record that says "settled" or "suspended" was the whole decision already. The record of a
// page that has none is written only where it says more than the folder it lies in, which the page
// store still trusts by itself.
//
// It runs before the move, on the paths as they were, and the records then move with their
// storage folders. Once it is done, settledName says so, since a run after the folders began to
// move would not find them all where it looks. A failure puts page-file-storage back, and that
// file with it.
func settleTrust(ctx context.Context, h *Home, f folders, storage string) error {
	marker := filepath.Join(storage, settledName)
	if _, err := os.Stat(marker); err == nil {
		return nil
	}
	if err := settleAll(ctx, h, f, storage); err != nil {
		return err
	}
	if err := os.MkdirAll(storage, 0o700); err != nil {
		return err
	}
	return pagestorage.WriteAtomic(marker, []byte("The update to 1.0.0 wrote the trust of pages from page_consent and page_owners into their records here.\n"))
}

// settledName is the file in page-file-storage that says that settleTrust is done. The page store
// reads only the folders there.
const settledName = "settled-1.0.0"

func settleAll(ctx context.Context, h *Home, f folders, storage string) error {
	threads := map[string]bool{}
	var answers []answerRow
	var writes []string
	err := query(ctx, h, `SELECT id FROM threads`, func(scan func(...any) error) error {
		var id string
		err := scan(&id)
		threads[id] = true
		return err
	})
	if err == nil {
		err = query(ctx, h, `SELECT path, allowed, updated_at FROM page_consent`, func(scan func(...any) error) error {
			var a answerRow
			err := scan(&a.path, &a.allowed, &a.at)
			answers = append(answers, a)
			return err
		})
	}
	var owners []ownerRow
	if err == nil {
		err = query(ctx, h, `SELECT path, thread_id, how FROM page_owners`, func(scan func(...any) error) error {
			var o ownerRow
			err := scan(&o.path, &o.thread, &o.how)
			if o.how == "written" && threads[o.thread] {
				owners = append(owners, o)
				writes = append(writes, o.path)
			}
			return err
		})
	}
	if err != nil {
		return err
	}
	dirs, err := storageFolders(storage)
	if err != nil {
		return err
	}
	// The pages that something older may decide for.
	var paths []string
	for _, a := range answers {
		paths = append(paths, a.path)
	}
	paths = append(paths, writes...)
	for _, d := range dirs {
		if rec, err := readTrust(d.dir); err == nil && rec.exists && !rec.settled() {
			paths = append(paths, d.key)
		}
	}
	pagesRoots := f.spellings(pagesName)
	if real, err := filepath.EvalSymlinks(f.pages()); err == nil {
		pagesRoots = append(pagesRoots, real, fsx.OnDiskPath(real))
	}
	done := map[string]bool{}
	for _, p := range paths {
		real, _ := onDiskOf(p)
		if done[real] {
			continue
		}
		done[real] = true
		if err := settleOne(h, storage, dirs, real, pageTrustInputs{
			answers: answers, owners: owners, threads: threads, pagesRoots: pagesRoots,
		}); err != nil {
			return fmt.Errorf("%s: %w", real, err)
		}
	}
	return nil
}

type answerRow struct {
	path    string
	allowed bool
	at      int64
}

type ownerRow struct{ path, thread, how string }

type pageTrustInputs struct {
	answers    []answerRow
	owners     []ownerRow // the written ones of threads that are there
	threads    map[string]bool
	pagesRoots []string
}

// query runs q and calls each for its rows.
func query(ctx context.Context, h *Home, q string, each func(scan func(...any) error) error) error {
	rows, err := h.DB.QueryContext(ctx, q)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		if err := each(rows.Scan); err != nil {
			return err
		}
	}
	return rows.Err()
}

// onDiskOf is the key a page store gives the file at p: its path with links resolved, as its volume
// spells it, and whether it is there. A file that is not there keeps the path it was kept under.
func onDiskOf(p string) (string, bool) {
	if real, err := filepath.EvalSymlinks(p); err == nil {
		return fsx.OnDiskPath(real), true
	}
	return p, false
}

// sameFile reports whether a row kept under p is one of the file at real: p itself, or another
// spelling of it by a daemon from before keys were on-disk spellings.
func sameFile(p, real string) bool { return p == real || fsx.OtherSpelling(p, real) }

// storageFolder is one folder of page-file-storage that says whose it is.
type storageFolder struct {
	dir, key string
	written  time.Time // its path file's, which every write of the storage rewrites
}

func storageFolders(storage string) ([]storageFolder, error) {
	entries, err := os.ReadDir(storage)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []storageFolder
	for _, e := range entries {
		dir := filepath.Join(storage, e.Name())
		path := filepath.Join(dir, pathName)
		b, err := os.ReadFile(path)
		if !e.IsDir() || err != nil || storageName(string(b)) != e.Name() {
			continue
		}
		fi, err := os.Stat(path)
		if err != nil {
			continue
		}
		out = append(out, storageFolder{dir: dir, key: string(b), written: fi.ModTime()})
	}
	return out, nil
}

// folderOf is the storage folder the page store reads for the page at real (storageOf): its own,
// else the newest of another spelling's, else its own that is not there yet. keptAs is the key
// its path file says.
func folderOf(storage string, dirs []storageFolder, real string) (dir, keptAs string) {
	own := filepath.Join(storage, storageName(real))
	if _, err := os.Stat(own); err == nil {
		return own, real
	}
	var newest time.Time
	dir, keptAs = own, real
	for _, d := range dirs {
		if fsx.OtherSpelling(d.key, real) && d.written.After(newest) {
			newest, dir, keptAs = d.written, d.dir, d.key
		}
	}
	return dir, keptAs
}

// trustRecord is a page's artifact.json as fields, so that writing it keeps what this step does
// not know.
type trustRecord struct {
	exists bool
	fields map[string]json.RawMessage
}

func readTrust(dir string) (trustRecord, error) {
	b, err := os.ReadFile(filepath.Join(dir, trustName))
	if errors.Is(err, fs.ErrNotExist) {
		return trustRecord{fields: map[string]json.RawMessage{}}, nil
	}
	if err != nil {
		return trustRecord{}, err
	}
	r := trustRecord{exists: true}
	if err := json.Unmarshal(b, &r.fields); err != nil || r.fields == nil || r.str("id") == "" {
		// The page store refuses such a record, and so the page's trust: it stays so.
		return trustRecord{}, errors.New("invalid trust record")
	}
	return r, nil
}

func (r trustRecord) str(k string) string {
	var s string
	_ = json.Unmarshal(r.fields[k], &s)
	return s
}

func (r trustRecord) flag(k string) bool {
	var b bool
	_ = json.Unmarshal(r.fields[k], &b)
	return b
}

func (r trustRecord) num(k string) int {
	var n int
	_ = json.Unmarshal(r.fields[k], &n)
	return n
}

func (r trustRecord) set(k string, v any) {
	b, _ := json.Marshal(v)
	r.fields[k] = b
}

func (r trustRecord) settled() bool { return r.flag("settled") || r.flag("suspended") }

// What the user answered, as a record's "bridge" says it.
const (
	unanswered = 0
	allowed    = 1
	refused    = 2
)

// digest is the page store's contentDigest.
func digest(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// settleOne writes the record of the page at real as the page store would have read it.
func settleOne(h *Home, storage string, dirs []storageFolder, real string, in pageTrustInputs) error {
	dir, keptAs := folderOf(storage, dirs, real)
	rec, err := readTrust(dir)
	if err != nil {
		h.Log.Warn("upgrade: a page's trust record does not parse, so it stays untrusted as it was", "page", real, "dir", dir)
		return nil
	}
	if rec.settled() {
		return nil
	}
	said := rec.num("bridge")
	if said == unanswered {
		said = newestAnswer(in.answers, real)
	}
	id := rec.str("id")
	made := id != "" || pagesThread(in.pagesRoots, in.threads, real)
	_, there := onDiskOf(real)
	wrote := !made && said == unanswered && there && slices.ContainsFunc(in.owners, func(o ownerRow) bool { return sameFile(o.path, real) })
	if id == "" && said == unanswered && !wrote {
		return nil // untrusted, or trusted by its folder, which the page store still reads
	}
	if id == "" {
		id = digest("page:" + real)
		rec.set("id", id)
		if !made && !wrote {
			rec.set("manual", true)
		}
		rec.set("revision", digest("revision:"+id))
	}
	if said == refused {
		rec.set("suspended", true)
	}
	rec.set("settled", true)
	b, err := json.Marshal(rec.fields)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(dir, pathName)); errors.Is(err, fs.ErrNotExist) {
		if err := pagestorage.WriteAtomic(filepath.Join(dir, pathName), []byte(keptAs)); err != nil {
			return err
		}
	}
	return pagestorage.WriteAtomic(filepath.Join(dir, trustName), b)
}

// newestAnswer is what the user last answered for the page at real, under any of its spellings: the
// newest row, and of rows of one time the one under real.
func newestAnswer(answers []answerRow, real string) int {
	var best *answerRow
	for i, a := range answers {
		if !sameFile(a.path, real) {
			continue
		}
		if best == nil || a.at > best.at || a.at == best.at && a.path == real && best.path != real {
			best = &answers[i]
		}
	}
	switch {
	case best == nil:
		return unanswered
	case best.allowed:
		return allowed
	}
	return refused
}

// pagesThread reports whether real lies in the folder of a thread that is there, in the pages
// folder: what the page store trusted by its place.
func pagesThread(roots []string, threads map[string]bool, real string) bool {
	for _, root := range roots {
		rel, err := filepath.Rel(root, real)
		if err != nil || !filepath.IsLocal(rel) {
			continue
		}
		id, rest, ok := strings.Cut(filepath.ToSlash(rel), "/")
		return ok && rest != "" && threads[id]
	}
	return false
}
