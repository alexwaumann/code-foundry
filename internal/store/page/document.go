package page

import (
	"bytes"
	"context"
	"errors"
)

// MaxArtifactDocument matches the ceiling for injecting HTML in the preview
// server. Metadata-only access and ordinary preview limits are unchanged.
const MaxArtifactDocument = 16 << 20

var ErrArtifactTooLarge = errors.New("verified artifact document exceeds 16 MiB")

func (a *Access) setDocument(doc artifactRecord) {
	a.ArtifactID, a.DocumentID, a.ArtifactSDK = doc.ID, doc.DocumentID, doc.SDK
	if doc.Manual {
		a.TrustState, a.TrustRevision, a.Consent = TrustManual, doc.Revision, doc.Bridge
	}
	a.DirectPreview = doc.DocumentID != "" && !doc.SDK && doc.Size <= MaxArtifactDocument
}

// OpenArtifact checks the file once and captures the exact bytes that went
// into its digest. Never reopen the path to obtain the body after checking it.
func (s *Store) OpenArtifact(ctx context.Context, path, documentID string) (Access, []byte, error) {
	if documentID == "" {
		return Access{}, nil, ErrUnverifiedArtifact
	}
	real, err := s.Resolve(path)
	if err != nil {
		return Access{}, nil, err
	}
	var body bytes.Buffer
	_, doc, err := s.verifiedArtifact(ctx, real, documentID, &body)
	if err != nil {
		return Access{}, nil, err
	}
	a, err := s.access(ctx, real)
	if err != nil {
		return Access{}, nil, err
	}
	a.setDocument(doc)
	// Present and empty must be distinguishable from a metadata-only reply.
	if body.Len() == 0 {
		return a, []byte{}, nil
	}
	return a, body.Bytes(), nil
}
