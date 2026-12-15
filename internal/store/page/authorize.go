package page

import (
	"context"
	"os"
	"path/filepath"

	"github.com/alexwaumann/code-foundry/internal/pagestorage"
)

// ArtifactDocument identifies a host-delivered edition. A path, an owner or
// the IDs alone confer no access.
type ArtifactDocument struct {
	Path, ArtifactID, DocumentID string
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

// CheckArtifactUse also detects an edited file, which does not go through
// saveArtifact: the view has to load the new edition. Check every data
// delivery, including the first snapshot.
func (s *Store) CheckArtifactUse(ctx context.Context, doc ArtifactDocument) error {
	return s.checkArtifactUse(ctx, &artifactUse{doc: doc})
}

func (s *Store) checkArtifactUse(ctx context.Context, use *artifactUse) error {
	if err := context.Cause(ctx); err != nil {
		return err
	}
	if use.doc.DocumentID == "" || use.doc.ArtifactID == "" {
		return ErrRefused
	}
	real, err := s.Resolve(use.doc.Path)
	if err != nil || real != use.doc.Path {
		return ErrRefused
	}
	ed, err := s.edition(ctx, real, use.doc.DocumentID)
	if err != nil || !ed.sdk {
		return ErrRefused
	}
	use.binding = ed.Binding
	s.storeMu.Lock()
	defer s.storeMu.Unlock()
	if err := context.Cause(ctx); err != nil {
		return err
	}
	dir, _, current, err := s.record(ctx, real)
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
