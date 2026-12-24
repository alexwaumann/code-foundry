package commandtest

import (
	"context"
	"path/filepath"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
)

var _ command.ArtifactAttacher = (*Thread)(nil)

// AttachArtifact records its params and answers the card "html-1" of an artifact "a-1" with these
// files. With CardShown it is one that was there, unless again is asked for; CardEarlier is the
// older card's id, and with TakenOff the thread does not link the artifact.
func (s *Thread) AttachArtifact(_ context.Context, p command.AttachArtifactParams) (*command.AttachArtifactResult, error) {
	s.Attached = append(s.Attached, p)
	if s.Err != nil {
		return nil, s.Err
	}
	kind, err := artifact.KindOf(p.Files)
	if err != nil {
		return nil, err
	}
	a := &artifact.Artifact{ID: "a-1", Kind: kind, GivenTitle: p.Title, FileTitle: filepath.Base(p.Files[0]), Description: p.Description, Icon: p.Icon, Files: p.Files}
	if !s.TakenOff {
		a.Links = []artifact.Link{{ThreadID: p.ThreadID, Source: artifact.Attached}}
	}
	return &command.AttachArtifactResult{ItemID: "html-1", Artifact: a, Linked: !s.TakenOff, Reused: s.CardShown && !p.Again, EarlierItemID: s.CardEarlier}, nil
}

// ShowVisual records its arguments in Visuals and answers the item "html-1".
func (s *Thread) ShowVisual(_ context.Context, threadID, html, title string) (string, error) {
	s.Visuals = append(s.Visuals, [3]string{threadID, html, title})
	return "html-1", s.Err
}
