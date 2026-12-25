package thread

import (
	"context"
	"errors"
	"path/filepath"
	"reflect"

	"github.com/alexwaumann/code-foundry/internal/store/artifact"
)

// Artifacts in threads. The artifact store has the records and which threads link them
// (internal/store/artifact); this store has the threads' conversations, where an artifact that was
// attached has a card, and tells the other what a thread's Claude does with files.

// Artifacts is the artifact store as the threads use it (*artifact.Store).
type Artifacts interface {
	Attach(ctx context.Context, threadID string, why artifact.Source, a artifact.Attachment) (rec *artifact.Artifact, linked bool, err error)
	// Edited: the thread's Claude wrote the file with one of its edit tools.
	Edited(threadID, path string)
	// ThreadProjects: the thread works in other projects than before.
	ThreadProjects(threadID string)
	// ThreadRemoved: the thread is gone, and has no process any more.
	ThreadRemoved(threadID string)
	// TurnEnded: Claude ended a turn of the thread. It may read files for a while.
	TurnEnded(threadID string)
	// Get is the record with that id (artifactrefs.go).
	Get(id string) (*artifact.Artifact, error)
	// Link links the artifact to the thread, or with linked false takes it off.
	Link(ctx context.Context, id, threadID string, why artifact.Source, linked bool) (*artifact.Artifact, bool, error)
	// KeptFrom and Shown are the rule of Ember's artifacts (artifact.Private).
	KeptFrom(a *artifact.Artifact, who artifact.Who) bool
	Shown(a *artifact.Artifact, who artifact.Who) *artifact.Artifact
}

var _ Artifacts = (*artifact.Store)(nil)

// SetArtifacts sets the artifact store, which is opened after this one: it needs the threads.
func (m *Manager) SetArtifacts(a Artifacts) { m.artifacts.Store(&a) }

// artifactStore is the artifact store, nil without one.
func (m *Manager) artifactStore() Artifacts {
	if a := m.artifacts.Load(); a != nil {
		return *a
	}
	return nil
}

// errNoArtifacts is an attach to a manager without an artifact store.
var errNoArtifacts = errors.New("this daemon keeps no artifacts")

// AttachOptions is what AttachArtifact attaches. Its files are absolute paths.
type AttachOptions struct {
	artifact.Attachment
	// Again adds a card also if one was already shown since the user last wrote.
	Again bool
}

// Attached is what AttachArtifact did.
type Attached struct {
	Item     Item
	Artifact *artifact.Artifact
	// Linked is false when the thread does not link the artifact, because somebody took it off.
	Linked bool
	// Reused: Item is a card that was there already, with the texts and files of now.
	Reused bool
	// Earlier is the id of an older card of the same artifact, if a new one was added.
	Earlier string
}

// AttachArtifact makes the files an artifact, or finds the one that they are, links it to the
// thread and puts a card for it in the conversation, inside the running turn if there is one.
func (m *Manager) AttachArtifact(ctx context.Context, id string, o AttachOptions) (Attached, error) {
	store := m.artifactStore()
	if store == nil {
		return Attached{}, errNoArtifacts
	}
	kind, err := artifact.KindOf(o.Files)
	if err != nil {
		return Attached{}, err
	}
	if kind == artifact.Page {
		if err := checkPage(m.opts.Home, []string{m.opts.PagesRoot, m.opts.PagesLink}, o.Files[0]); err != nil {
			return Attached{}, err
		}
	}
	// A card's path is relative to the thread's checkout, which a setup is still making.
	if err := m.waitSetup(ctx, id); err != nil {
		return Attached{}, err
	}
	var res Attached
	if res.Artifact, res.Linked, err = store.Attach(ctx, id, artifact.Attached, o.Attachment); err != nil {
		return Attached{}, err
	}
	card := HTMLPage{Artifact: res.Artifact.ID, ArtifactKind: kind, Title: res.Artifact.GivenTitle, Description: res.Artifact.Description, Icon: res.Artifact.Icon}
	if kind == artifact.Images {
		card.Files = res.Artifact.Files
	}
	res.Item, err = m.verbItem(ctx, id, func(s Thread) (Item, error) {
		card := card
		card.BaseDir = s.WorktreePath
		if card.BaseDir == "" {
			card.BaseDir = m.opts.Home
		}
		card.Path = cardPath(m.opts.Home, card.BaseDir, o.Files[0])
		return Item{Kind: KindHTML, HTML: &card}, nil
	}, func(w itemWriter) (Item, bool) {
		prev, ok := w.log.shownCard(card.Artifact, res.Artifact.Files, false)
		if !ok || o.Again {
			if older, ok := w.log.shownCard(card.Artifact, res.Artifact.Files, true); ok {
				res.Earlier = older.ID
			}
			return Item{}, false
		}
		res.Reused = true
		next := card
		next.Path, next.BaseDir = prev.HTML.Path, prev.HTML.BaseDir
		if o.Icon == "" {
			next.Thumbnail = prev.HTML.Thumbnail // of a card from before v1.0.0; an icon takes its place
		}
		if cardFile(prev.HTML) != filepath.Clean(o.Files[0]) {
			next.Path = cardPath(m.opts.Home, next.BaseDir, o.Files[0])
		}
		if !reflect.DeepEqual(next, *prev.HTML) {
			if got, ok := w.change(prev.ID, func(it *Item) { it.HTML = &next }); ok {
				return got, true
			}
		}
		return prev, true
	})
	if err == nil && kind == artifact.Page {
		m.recordPage(id, filepath.Clean(o.Files[0]), pageShown) // reused too: showing it again is the latest show
	}
	return res, err
}

// fileWritten is told of a file that thread id's Claude wrote with an edit tool: replayed when
// that was a line of the transcript that Claude read again, which edits nothing.
func (m *Manager) fileWritten(id, path string, replayed bool) {
	if isPage(path) {
		m.recordPage(id, path, pageWritten)
	}
	if a := m.artifactStore(); a != nil && !replayed {
		a.Edited(id, path)
	}
}

// turnEnded tells the artifact store that a turn of thread id ended, off the runner's goroutine:
// it copies the files that the turn changed.
func (m *Manager) turnEnded(id string) {
	a := m.artifactStore()
	if a == nil {
		return
	}
	m.wg.Add(1) // Shutdown waits for it, so the database is open while it writes
	go func() {
		defer m.wg.Done()
		a.TurnEnded(id)
	}()
}

// projectsChanged tells the artifact store that thread id got or lost a project.
func (m *Manager) projectsChanged(id string) {
	if a := m.artifactStore(); a != nil {
		a.ThreadProjects(id)
	}
}

// artifactsLeft tells the artifact store that thread id is gone.
func (m *Manager) artifactsLeft(id string) {
	if a := m.artifactStore(); a != nil {
		a.ThreadRemoved(id)
	}
}
