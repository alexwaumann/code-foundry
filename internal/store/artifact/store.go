package artifact

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/fsx"
)

// The longest texts that somebody can give an artifact, in characters.
const (
	MaxDescription = 1024
	MaxIcon        = 64
)

// Options configure a Store. DB is required.
type Options struct {
	DB *sql.DB
	// Root is the artifacts folder, with a folder for each thread (folders.go).
	Root string
	// Versions is the folder where versions are kept (versions.go), where no thread may write.
	Versions string
	// Files says which files may be read; nil: all of them.
	Files *fsx.Reader
	// CheckPage is an error for a path that is no page (page.Store.Resolve).
	CheckPage func(path string) error
	// Thread is the thread with that id, and whether there is one.
	Thread func(id string) (Thread, bool)
	// FolderRemoved is told of the folder of a thread that is gone, once it was removed.
	FolderRemoved func(threadID string)
	Bus           *bus.Bus
	Log           *slog.Logger
	Now           func() time.Time
}

// Thread is what the store knows of a thread.
type Thread struct {
	// CreatedBy is the thread that created it, "" for none.
	CreatedBy  string
	ProjectIDs []string
	// InTurn: Claude is working on a message of it, or waits on the user in the middle of that.
	InTurn bool
	// TurnStartedAt is when its latest turn began.
	TurnStartedAt time.Time
	// Resident: Ember's chat, whose artifacts are its own while no other thread links them (private.go).
	Resident bool
}

// Store keeps the records. Safe for concurrent use. What its Options call must not call it back.
type Store struct {
	o Options
	// mu is held while records change; reads take the snapshot.
	mu   sync.Mutex
	recs map[string]*Artifact // the values are shared with snapshots: replaced, never changed
	snap atomic.Pointer[Snapshot]
	// vmu is held while the files of an artifact are copied, compared or set back, one artifact
	// at a time: it is taken before mu, never after.
	vmu sync.Mutex
	// seen is, for each artifact, its files at the last look (versions.go). Guarded by vmu.
	seen map[string]seen
	// edits are, for each artifact, the threads whose Claude wrote one of its files with an edit
	// tool since their turn began (TurnEnded). Guarded by emu.
	emu   sync.Mutex
	edits map[string]map[string]bool
	// stopAt, set by tests, is asked at the steps of Restore whether to stop there (restore.go).
	stopAt func(step string) bool
	// failAt, set by tests, gives the error that a step of Restore for one file fails with, as a
	// disk would: "swap 0", "swap back 1".
	failAt func(step string) error
	// checked, set by tests, is told of a file beside a page once it is checked and before it is
	// opened, for a test of what is swapped in between (assets.go).
	checked func(rel string)
}

// New loads the records. Those that went with their last thread while nobody looked are
// removed, and so are the folders of threads that are gone.
func New(ctx context.Context, o Options) (*Store, error) {
	if o.DB == nil {
		return nil, errors.New("artifact: a database is required")
	}
	if o.Bus == nil {
		o.Bus = bus.New()
	}
	if o.Log == nil {
		o.Log = slog.Default()
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Thread == nil {
		o.Thread = func(string) (Thread, bool) { return Thread{}, true }
	}
	if o.Versions != "" {
		// Its files are opened with no link on the way (disk_darwin.go), so it is named without one.
		if err := os.MkdirAll(o.Versions, 0o700); err != nil {
			return nil, fmt.Errorf("artifact: versions folder: %w", err)
		}
		real, err := filepath.EvalSymlinks(o.Versions)
		if err != nil {
			return nil, fmt.Errorf("artifact: versions folder: %w", err)
		}
		o.Versions = fsx.OnDiskPath(real)
	}
	recs, err := load(ctx, o.DB)
	if err != nil {
		return nil, err
	}
	s := &Store{o: o, recs: recs, seen: map[string]seen{}, edits: map[string]map[string]bool{}}
	s.snap.Store(newSnapshot(recs))
	if err := s.change(ctx, func(d *draft) error {
		for id, a := range recs {
			if d.release(id); d.recs[id] != nil && !slices.Equal(s.projects(a), a.ProjectIDs) {
				d.edit(id)
			}
		}
		return nil
	}); err != nil {
		return nil, err
	}
	s.removeFolders()
	s.recoverSwaps(ctx)
	s.sweepVersions()
	s.CheckFiles(ctx)
	return s, nil
}

// Snapshot is every record as it is now.
func (s *Store) Snapshot() *Snapshot { return s.snap.Load() }

// Get is the artifact with that id.
func (s *Store) Get(id string) (*Artifact, error) {
	if a := s.Snapshot().Get(id); a != nil {
		return a, nil
	}
	return nil, unknown(id)
}

func unknown(id string) error { return fmt.Errorf("%w: no artifact %s", ErrNotFound, id) }

// Find are the artifacts that the file at path is a file of: at most one page or document, and
// any number of images. The path may be another name of the file (a link, other capitals).
func (s *Store) Find(path string) []*Artifact {
	return s.Snapshot().byFile[find(path)]
}

// draft is a change of records that is being made: put and drop collect what is saved,
// published and shown together.
type draft struct {
	s     *Store
	recs  map[string]*Artifact
	dirty map[string]bool
	now   time.Time
}

// edit is the record id to change, a copy that nobody else has.
func (d *draft) edit(id string) *Artifact {
	a := d.recs[id]
	if a == nil || d.dirty[id] {
		return a
	}
	a = a.clone()
	d.put(a)
	return a
}

func (d *draft) put(a *Artifact) { d.recs[a.ID], d.dirty[a.ID] = a, true }

func (d *draft) drop(id string) {
	delete(d.recs, id)
	d.dirty[id] = true
}

// release removes the record id if nothing keeps it: it is not saved, and no thread has a link
// to it.
func (d *draft) release(id string) {
	if a := d.recs[id]; a != nil && len(a.Links) == 0 && !a.Saved {
		d.drop(id)
	}
}

// change makes one change of the records: what f did to the draft is saved, then shown and
// published at once. An error of f, or of the database, changes nothing.
func (s *Store) change(ctx context.Context, f func(d *draft) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := &draft{s: s, recs: maps.Clone(s.recs), dirty: map[string]bool{}, now: s.o.Now().Round(0).Truncate(time.Millisecond)}
	if err := f(d); err != nil {
		return err
	}
	if len(d.dirty) == 0 {
		return nil
	}
	for id := range d.dirty {
		if a := d.recs[id]; a != nil {
			a.ProjectIDs = s.projects(a)
		}
	}
	ids := slices.Sorted(maps.Keys(d.dirty))
	// A change that was asked for is not left half done because its caller went away.
	if err := write(context.WithoutCancel(ctx), s.o.DB, d.recs, ids); err != nil {
		return err
	}
	before := s.recs
	s.recs = d.recs
	snap := newSnapshot(d.recs)
	bus.Commit(s.o.Bus, func() { s.snap.Store(snap) }, bus.Of(Changed{IDs: ids}))
	for _, id := range ids {
		if d.recs[id] != nil {
			continue
		}
		// Its versions and its folder go with it. Nothing else knows them.
		if s.o.Versions != "" {
			if err := removeTree(s.keepDir(id)); err != nil {
				s.o.Log.Warn("remove the versions of an artifact that is gone", "artifact", id, "err", err)
			}
		}
		if a := before[id]; a != nil {
			s.removeOwnFolder(a, d.recs)
		}
	}
	return nil
}

// projects are the ProjectIDs of a as its threads are now.
func (s *Store) projects(a *Artifact) []string {
	ids, linked := []string{}, false
	for _, l := range a.Links {
		if t, ok := s.o.Thread(l.ThreadID); ok && !l.Off {
			ids, linked = append(ids, t.ProjectIDs...), true
		}
	}
	if !linked {
		return a.ProjectIDs
	}
	slices.Sort(ids)
	return slices.Compact(ids)
}

// ThreadProjects is told that a thread works in other projects than before.
func (s *Store) ThreadProjects(threadID string) {
	err := s.change(context.Background(), func(d *draft) error {
		for id, a := range s.recs {
			if a.LinkedBy(threadID) && !slices.Equal(s.projects(a), a.ProjectIDs) {
				d.edit(id) // change sets them
			}
		}
		return nil
	})
	if err != nil {
		s.o.Log.Warn("note the projects of an artifact's thread", "thread", threadID, "err", err)
	}
}

// Attachment is what a thread attaches or somebody opens.
type Attachment struct {
	// ID is the artifact that the files are of; "" finds it by the files, or makes one.
	ID string
	// Files are absolute paths: one page, one document, or images.
	Files []string
	// Texts that replace what the record has; "" keeps it.
	Title, Description, Icon string
}

// Attach is the artifact that a's files are, linked to the thread for the reason why. The same
// file is the same artifact, and so are the same images. With a.ID that artifact gets these files
// in place of the ones it had: images that were made anew, or a file that moved.
//
// linked is false when the thread does not link it, because somebody took it off (relinks).
func (s *Store) Attach(ctx context.Context, threadID string, why Source, a Attachment) (_ *Artifact, linked bool, err error) {
	kind, err := KindOf(a.Files)
	if err != nil {
		return nil, false, err
	}
	a.Title, a.Description, a.Icon = oneLine(a.Title), strings.TrimSpace(a.Description), strings.ToLower(strings.TrimSpace(a.Icon))
	if err := checkTexts(a.Description, a.Icon); err != nil {
		return nil, false, err
	}
	files, err := s.onDisk(kind, a.Files)
	if err != nil {
		return nil, false, err
	}
	fileTitle := titleOf(kind, files)
	var id string
	err = s.change(ctx, func(d *draft) error {
		if _, ok := s.o.Thread(threadID); !ok {
			return fmt.Errorf("%w: no thread %s", ErrNotFound, threadID)
		}
		rec, err := d.at(kind, a.ID, files)
		if err != nil {
			return err
		}
		if rec == nil {
			rec = &Artifact{ID: newID(), Kind: kind, CreatedAt: d.now}
			d.put(rec)
		}
		rec = d.edit(rec.ID)
		id = rec.ID
		rec.Files, rec.FileTitle, rec.UpdatedAt = files, fileTitle, d.now
		if a.Title != "" {
			rec.GivenTitle = a.Title
		}
		if a.Description != "" {
			rec.Description = a.Description
		}
		if a.Icon != "" {
			rec.Icon = a.Icon
		}
		d.link(id, threadID, why)
		return nil
	})
	if err != nil {
		return nil, false, err
	}
	rec, err := s.Get(id)
	if err != nil {
		return nil, false, err
	}
	return rec, rec.LinkedBy(threadID), nil
}

// at is the record that the files are of, nil for a new one: the one called id, or without an id
// the one with this file, or with these images.
func (d *draft) at(kind Kind, id string, files []string) (*Artifact, error) {
	var other *Artifact
	for _, a := range d.recs {
		if a.Kind == kind && sameFiles(a.Files, files) && (other == nil || a.CreatedAt.Before(other.CreatedAt)) {
			other = a
		}
	}
	if id == "" {
		return other, nil
	}
	a := d.recs[id]
	switch {
	case a == nil:
		return nil, unknown(id)
	case a.Kind != kind:
		return nil, fmt.Errorf("%w: artifact %s is %s, not %s", ErrInvalidArgument, id, a.Kind.what(), kind.what())
	case kind != Images && other != nil && other != a:
		return nil, fmt.Errorf("%w: %s is a file of artifact %s already", ErrInvalidArgument, files[0], other.ID)
	}
	return a, nil
}

// sameFiles reports whether a and b are the same files, in any order.
func sameFiles(a, b []string) bool {
	return len(a) == len(b) && !slices.ContainsFunc(a, func(f string) bool { return !slices.Contains(b, f) })
}

func (k Kind) what() string {
	switch k {
	case Page:
		return "a page"
	case Document:
		return "a document"
	}
	return "images"
}

func checkTexts(description, icon string) error {
	if utf8.RuneCountInString(description) > MaxDescription {
		return fmt.Errorf("%w: the description has more than %d characters", ErrInvalidArgument, MaxDescription)
	}
	if utf8.RuneCountInString(icon) > MaxIcon {
		return fmt.Errorf("%w: the icon has more than %d characters", ErrInvalidArgument, MaxIcon)
	}
	return nil
}

// Texts are what an artifact says of itself. A nil one stays as it is, and an empty one is
// taken away: without a title it goes by its file's own.
type Texts struct{ Title, Description, Icon *string }

// Describe changes what the artifact says of itself.
func (s *Store) Describe(ctx context.Context, id string, t Texts) (*Artifact, error) {
	err := s.change(ctx, func(d *draft) error {
		old := d.recs[id]
		if old == nil {
			return unknown(id)
		}
		next := old.clone()
		if t.Title != nil {
			next.GivenTitle = oneLine(*t.Title)
		}
		if t.Description != nil {
			next.Description = strings.TrimSpace(*t.Description)
		}
		if t.Icon != nil {
			next.Icon = strings.ToLower(strings.TrimSpace(*t.Icon))
		}
		if err := checkTexts(next.Description, next.Icon); err != nil {
			return err
		}
		if next.GivenTitle == old.GivenTitle && next.Description == old.Description && next.Icon == old.Icon {
			return nil
		}
		next.UpdatedAt = d.now
		d.put(next)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return s.Get(id)
}

// Edited is told of a file that a thread's Claude wrote with one of its edit tools. If the file
// is an artifact's, the thread links that, also when the link had been taken off.
func (s *Store) Edited(threadID, path string) {
	found := s.Find(path)
	if len(found) == 0 {
		return
	}
	// Read here, not under the lock.
	titles := map[string]string{}
	for _, a := range found {
		titles[a.ID] = titleOf(a.Kind, a.Files)
	}
	for id := range titles {
		s.noteEdit(id, threadID)
	}
	err := s.change(context.Background(), func(d *draft) error {
		if _, ok := s.o.Thread(threadID); !ok {
			return nil
		}
		for id, title := range titles {
			if a := d.edit(id); a != nil {
				a.FileTitle, a.UpdatedAt = title, d.now
				d.link(id, threadID, Edited)
			}
		}
		return nil
	})
	if err != nil {
		s.o.Log.Warn("note a thread's edit of an artifact", "thread", threadID, "path", path, "err", err)
	}
}

// idName is an artifact's id, as newID makes it.
var idName = regexp.MustCompile(`^a-[0-9a-f]{12}$`)

// newID is a new artifact's id: "a-" and 12 hex digits.
func newID() string {
	var b [6]byte
	_, _ = rand.Read(b[:]) // never fails (crypto/rand)
	return "a-" + hex.EncodeToString(b[:])
}
