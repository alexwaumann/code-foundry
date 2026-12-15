package page

import (
	"context"
	"os"
	"path/filepath"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/pagestorage"
)

// ArtifactDocument identifies a host-delivered edition. A path, an owner or
// the IDs alone confer no access.
type ArtifactDocument struct {
	Path, ArtifactID, DocumentID string
}

type artifactUse struct {
	doc                 ArtifactDocument
	dir, group, binding string
	cancel              context.CancelCauseFunc
}

func (u *artifactUse) allowed(record artifactRecord) bool {
	return record.trusted() && record.ID == u.doc.ArtifactID && record.Binding == u.binding && record.Decisions[u.group]
}

// saveArtifact is called under storeMu. Revoke only affected work, including
// pending reads. A later regrant cannot revive an earlier operation.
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
// cache hit. Registration and the final permission check share the lock
// with permission changes. Call release when the operation ends.
func (s *Store) BeginArtifactUse(ctx context.Context, doc ArtifactDocument, group string) (context.Context, func(), error) {
	use := &artifactUse{doc: doc, group: group}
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
func (s *Store) CheckArtifactUse(ctx context.Context, doc ArtifactDocument, group string) error {
	return s.checkArtifactUse(ctx, &artifactUse{doc: doc, group: group})
}

func (s *Store) checkArtifactUse(ctx context.Context, use *artifactUse) error {
	if err := context.Cause(ctx); err != nil {
		return err
	}
	if use.doc.DocumentID == "" || use.doc.ArtifactID == "" || !slices.ContainsFunc(artifactGroups, func(g ArtifactPermission) bool { return g.Name == use.group }) {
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
	dir, _, current, err := s.record(real)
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
