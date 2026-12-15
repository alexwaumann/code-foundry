package page

import (
	"context"
	"errors"
)

// MaxArtifactDocument matches the ceiling for injecting HTML in the preview
// server. Metadata-only access and ordinary preview limits are unchanged.
const MaxArtifactDocument = 16 << 20

var ErrArtifactTooLarge = errors.New("verified artifact document exceeds 16 MiB")

func (a *Access) setDocument(ed edition) {
	a.ArtifactID, a.DocumentID, a.ArtifactSDK, a.TrustRevision = ed.ID, ed.documentID, ed.sdk, ed.Revision
	if ed.Manual {
		a.TrustState, a.Consent = TrustManual, ed.Bridge
	}
	a.DirectPreview = ed.documentID != "" && !ed.sdk
}

// OpenArtifact reads the file once and returns the exact bytes that its
// document ID covers. Never reopen the path to obtain the body after that.
func (s *Store) OpenArtifact(ctx context.Context, path, documentID string) (Access, []byte, error) {
	if documentID == "" {
		return Access{}, nil, ErrUnverifiedArtifact
	}
	real, err := s.Resolve(path)
	if err != nil {
		return Access{}, nil, err
	}
	ed, err := s.edition(ctx, real, documentID)
	if err != nil {
		return Access{}, nil, err
	}
	a, err := s.access(ctx, real)
	if err != nil {
		return Access{}, nil, err
	}
	a.setDocument(ed)
	// Present and empty must be distinguishable from a metadata-only reply.
	if ed.body == nil {
		ed.body = []byte{}
	}
	return a, ed.body, nil
}
