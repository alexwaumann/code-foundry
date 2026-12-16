package page

import (
	"cmp"
	"context"
	"os"
	"path/filepath"

	"github.com/alexwaumann/code-foundry/internal/pagestorage"
)

// ArtifactDocument identifies a host-delivered edition. A path, an owner or
// the IDs alone confer no access.
//
// A page in a frame is named by its path alone, as for its storage, its requests and its
// commands: its files come from the preview server, so there is no edition to hold it to, and
// the frame loads it again by itself after an edit. Its trust is all that counts.
type ArtifactDocument struct {
	Path, ArtifactID, DocumentID string
}

// Framed reports that the page is named by its path alone.
func (d ArtifactDocument) Framed() bool { return d.ArtifactID == "" && d.DocumentID == "" }

// Viewer names one view of the page, as the window calls it: what a limit for each copy of a
// page on screen is counted by.
func (d ArtifactDocument) Viewer(view string) string {
	return cmp.Or(d.DocumentID, d.Path) + "\x00" + view
}

type artifactUse struct {
	doc          ArtifactDocument
	dir, binding string
	cancel       context.CancelCauseFunc
}

func (u *artifactUse) allowed(record artifactRecord) bool {
	return record.trusted() && record.ID == u.doc.ArtifactID && record.Binding == u.binding
}

// saveArtifact is called under storeMu. A revocation stops every operation in flight,
// and trusting the page again cannot revive one.
func (s *Store) saveArtifact(dir, key string, doc artifactRecord) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if err := pagestorage.WriteAtomic(filepath.Join(dir, pathFile), []byte(key)); err != nil {
		return err
	}
	if err := writeArtifact(dir, doc); err != nil {
		return err
	}
	for use := range s.active {
		if use.dir == dir && !use.allowed(doc) {
			use.cancel(ErrRefused)
			delete(s.active, use)
		}
	}
	return nil
}

// BeginArtifactUse checks the trust before any provider lookup, including a
// cache hit. Registration and the final check share the lock with trust
// changes. Call release when the operation ends.
func (s *Store) BeginArtifactUse(ctx context.Context, doc ArtifactDocument) (context.Context, func(), error) {
	use := &artifactUse{doc: doc}
	active, cancel := context.WithCancelCause(ctx)
	use.cancel = cancel
	if err := s.checkArtifactUse(active, use); err != nil {
		cancel(err)
		return nil, nil, err
	}
	return active, func() {
		cancel(context.Canceled)
		s.storeMu.Lock()
		delete(s.active, use)
		s.storeMu.Unlock()
	}, nil
}

// heldArtifact is a page that a window shows, under the id the window gave that view of it.
type heldArtifact struct {
	doc    ArtifactDocument
	active context.Context
}

// HoldArtifact is BeginArtifactUse for as long as a window shows the page, as view. What the
// page gets in the meantime and may keep only while it is open ends with it (HeldArtifact).
// A window that lost the daemon holds the same view again.
func (s *Store) HoldArtifact(ctx context.Context, doc ArtifactDocument, view string) (context.Context, func(), error) {
	if view == "" {
		return nil, nil, ErrRefused
	}
	active, release, err := s.BeginArtifactUse(ctx, doc)
	if err != nil {
		return nil, nil, err
	}
	held := &heldArtifact{doc: doc, active: active}
	s.storeMu.Lock()
	defer s.storeMu.Unlock()
	if s.held == nil {
		s.held = make(map[string]*heldArtifact)
	}
	s.held[view] = held
	return active, func() {
		release()
		s.storeMu.Lock()
		defer s.storeMu.Unlock()
		if s.held[view] == held {
			delete(s.held, view)
		}
	}, nil
}

// HeldArtifact is a context that ends when the window closes that view of the page or its
// trust ends, if a window has it open.
func (s *Store) HeldArtifact(doc ArtifactDocument, view string) (context.Context, bool) {
	s.storeMu.Lock()
	defer s.storeMu.Unlock()
	held := s.held[view]
	if held == nil || held.doc != doc || held.active.Err() != nil {
		return nil, false
	}
	return held.active, true
}

// CheckArtifactUse also detects an edited file, which does not go through
// saveArtifact: the view has to load the new edition (but for a page in a frame). Check
// every data delivery, including the first snapshot.
func (s *Store) CheckArtifactUse(ctx context.Context, doc ArtifactDocument) error {
	return s.checkArtifactUse(ctx, &artifactUse{doc: doc})
}

func (s *Store) checkArtifactUse(ctx context.Context, use *artifactUse) error {
	if err := context.Cause(ctx); err != nil {
		return err
	}
	framed := use.doc.Framed()
	if !framed && (use.doc.DocumentID == "" || use.doc.ArtifactID == "") {
		return ErrRefused
	}
	real, err := s.Resolve(use.doc.Path)
	if err != nil || real != use.doc.Path {
		return ErrRefused
	}
	if !framed {
		ed, err := s.edition(ctx, real, use.doc.DocumentID)
		if err != nil || !ed.sdk {
			return ErrRefused
		}
		use.binding = ed.Binding
	}
	s.storeMu.Lock()
	defer s.storeMu.Unlock()
	if err := context.Cause(ctx); err != nil {
		return err
	}
	dir, _, current, err := s.record(ctx, real)
	if framed {
		// The trust it has now is the one that it uses, so its end ends the use.
		use.doc.ArtifactID, use.binding = current.ID, current.Binding
	}
	if err != nil || !use.allowed(current) {
		return ErrRefused
	}
	if use.cancel != nil {
		if s.active == nil {
			s.active = make(map[*artifactUse]struct{})
		}
		use.dir = dir
		s.active[use] = struct{}{}
	}
	return nil
}
