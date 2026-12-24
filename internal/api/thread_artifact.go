package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

var _ command.ArtifactAttacher = (*Thread)(nil)

var artifactKinds = map[artifact.Kind]v1.ArtifactKind{
	artifact.Page: v1.ArtifactKind_ARTIFACT_KIND_PAGE, artifact.Document: v1.ArtifactKind_ARTIFACT_KIND_DOCUMENT, artifact.Images: v1.ArtifactKind_ARTIFACT_KIND_IMAGES,
}

// AttachArtifact implements command.ArtifactAttacher (artifact.attach).
func (h *Thread) AttachArtifact(ctx context.Context, p command.AttachArtifactParams) (*command.AttachArtifactResult, error) {
	res, err := h.store.AttachArtifact(ctx, p.ThreadID, thread.AttachOptions{
		Attachment: artifact.Attachment{ID: p.ArtifactID, Files: p.Files, Title: p.Title, Description: p.Description, Icon: p.Icon},
		Again:      p.Again,
	})
	switch {
	case errors.Is(err, artifact.ErrNotFound):
		return nil, connect.NewError(connect.CodeNotFound, err)
	case errors.Is(err, artifact.ErrInvalidArgument):
		return nil, connect.NewError(connect.CodeInvalidArgument, err)
	case errors.Is(err, artifact.ErrGuarded):
		return nil, connect.NewError(connect.CodePermissionDenied, err)
	case err != nil:
		return nil, threadError(err)
	}
	return &command.AttachArtifactResult{ItemID: res.Item.ID, Artifact: res.Artifact, Linked: res.Linked, Reused: res.Reused, EarlierItemID: res.Earlier}, nil
}

// ShowVisual implements command.ArtifactAttacher (thread.visual.add).
func (h *Thread) ShowVisual(ctx context.Context, threadID, html, title string) (string, error) {
	it, err := h.store.ShowVisual(ctx, threadID, html, title)
	if err != nil {
		return "", threadError(err)
	}
	return it.ID, nil
}
