// Package artifact keeps a record of every artifact: something that an agent made for the user
// to look at and keep, a page (HTML), a document (Markdown) or images. What a reply draws in
// itself, a visual, is not one.
//
// A record is found by its id, or by the path of its file. A file becomes an artifact when a
// thread attaches it (artifact.attach) or somebody opens it as a page; a page that was only
// written is not one yet.
//
// Nobody owns an artifact. Threads link it, as they link pull requests, and any of them may edit
// it (link.go). It goes with the last thread that links it, and so does its file if it is in the
// artifacts folder (folders.go), unless the user saved it: then it stays until they delete it
// (delete.go), and outlives its checkout too (missing.go).
//
// From the first save on, a copy of its files is kept at the end of each turn that changed them:
// a version (versions.go). One version is current, and going back to an earlier one writes it to
// the file (restore.go).
//
// The store owns the records and publishes a Changed for each change of one. What a page may do
// and what it stored is the page store's (internal/store/page).
package artifact

import (
	"cmp"
	"errors"
	"slices"
	"time"
)

var (
	// ErrNotFound: no such artifact, thread or file.
	ErrNotFound = errors.New("not found")
	// ErrInvalidArgument: a file that cannot be an artifact, or arguments that do not go together.
	ErrInvalidArgument = errors.New("invalid argument")
	// ErrGuarded: the file is in a folder that the app never shows.
	ErrGuarded = errors.New("guarded")
)

// Kind is what an artifact is.
type Kind string

const (
	Page     Kind = "page"     // one HTML file
	Document Kind = "document" // one Markdown file
	Images   Kind = "images"   // one or more images
)

// Source is why a thread links an artifact.
type Source string

const (
	// Attached: the thread attached it.
	Attached Source = "attach"
	// Edited: the thread edited its file.
	Edited Source = "edit"
	// Opened: the thread opened it in a tab.
	Opened Source = "open"
	// ByUser: the user opened it from the thread, or tagged it in a message to it.
	ByUser Source = "user"
	// Manual: linked by hand (thread.artifact.link).
	Manual Source = "manual"
	// FromChild: it came up from a thread that this thread created.
	FromChild Source = "child"
)

// Link is one thread's link to an artifact.
type Link struct {
	ThreadID string
	Source   Source
	// ViaThreadID is, for FromChild, the thread's direct child that it came up through.
	ViaThreadID string
	LinkedAt    time.Time
	// Off: somebody took the link off by hand. It is kept so that only an edit or the user puts
	// it back (relinks).
	Off bool
}

// Artifact is a record. Those that the store gives out are never changed after.
type Artifact struct {
	ID   string
	Kind Kind
	// GivenTitle is the title somebody gave it, FileTitle what its file calls itself. Title is
	// the one to show.
	GivenTitle, FileTitle string
	Description, Icon     string
	// Files are absolute paths, symlinks resolved and spelled as on disk: one for a page or a
	// document, one or more for images.
	Files []string
	// Links are the threads' links, the oldest first, also those that are Off.
	Links []Link
	// ProjectIDs are the projects that those threads work in, sorted. Once no thread links it any
	// more they are those of the last that did.
	ProjectIDs           []string
	CreatedAt, UpdatedAt time.Time
	// Saved: the user put it in the library. It then stays when no thread links it.
	Saved bool
	// Current is the number of the version that the files are set to, 0 before the first.
	Current int
	// Versions are those kept, the oldest first: the last MaxVersions and the current one.
	Versions []Version
	// lastVersion is the highest number given, also to a version that is gone.
	lastVersion int
}

// Title is the title to show.
func (a *Artifact) Title() string { return cmp.Or(a.GivenTitle, a.FileTitle) }

// File is the file of a page or a document, and the first of images.
func (a *Artifact) File() string {
	if len(a.Files) == 0 {
		return ""
	}
	return a.Files[0]
}

// Threads are the links that count: those that nobody took off.
func (a *Artifact) Threads() []Link {
	return slices.DeleteFunc(slices.Clone(a.Links), func(l Link) bool { return l.Off })
}

// LinkedBy reports whether thread id links the artifact.
func (a *Artifact) LinkedBy(id string) bool {
	return slices.ContainsFunc(a.Links, func(l Link) bool { return l.ThreadID == id && !l.Off })
}

// Listed reports whether the app shows the artifact anywhere: it is saved, or a thread links it.
// One whose links were all taken off stays for as long as one of those threads does, since an
// edit brings it back.
func (a *Artifact) Listed() bool {
	return a.Saved || slices.ContainsFunc(a.Links, func(l Link) bool { return !l.Off })
}

// Versioned reports whether its versions are kept: it was saved once.
func (a *Artifact) Versioned() bool { return a.Saved || a.lastVersion > 0 }

// Version is the version with that number, nil for none.
func (a *Artifact) Version(n int) *Version {
	for i := range a.Versions {
		if a.Versions[i].Number == n {
			return &a.Versions[i]
		}
	}
	return nil
}

func (a *Artifact) clone() *Artifact {
	c := *a
	c.Files, c.Links, c.ProjectIDs, c.Versions = slices.Clone(a.Files), slices.Clone(a.Links), slices.Clone(a.ProjectIDs), slices.Clone(a.Versions)
	return &c
}

// Changed is published on the bus (bus.Publish[artifact.Changed]) when records changed, came or
// went, once Snapshot has them.
type Changed struct{ IDs []string }

// Snapshot is every record at one moment. It is never changed.
type Snapshot struct {
	// Artifacts are all of them, the latest change first.
	Artifacts []*Artifact
	byID      map[string]*Artifact
	byFile    map[string][]*Artifact
}

// Get is the artifact with that id, nil for none.
func (s *Snapshot) Get(id string) *Artifact { return s.byID[id] }

func newSnapshot(recs map[string]*Artifact) *Snapshot {
	s := &Snapshot{Artifacts: make([]*Artifact, 0, len(recs)), byID: make(map[string]*Artifact, len(recs)), byFile: map[string][]*Artifact{}}
	for id, a := range recs {
		s.Artifacts = append(s.Artifacts, a)
		s.byID[id] = a
	}
	slices.SortFunc(s.Artifacts, func(a, b *Artifact) int {
		return cmp.Or(b.UpdatedAt.Compare(a.UpdatedAt), cmp.Compare(a.ID, b.ID))
	})
	for _, a := range s.Artifacts {
		for _, f := range a.Files {
			if !slices.Contains(s.byFile[f], a) {
				s.byFile[f] = append(s.byFile[f], a)
			}
		}
	}
	return s
}
