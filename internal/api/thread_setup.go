package api

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// setupToProto is Thread.setup: the steps, without what the daemon keeps to run it again.
func setupToProto(s *thread.Setup) *v1.ThreadSetup {
	if s == nil {
		return nil
	}
	p := &v1.ThreadSetup{Phase: v1.ThreadSetupPhase(s.Phase), StartedAt: timestamp(s.StartedAt), EndedAt: timestamp(s.EndedAt), Error: s.Error, Background: s.Background}
	for _, st := range s.Steps {
		p.Steps = append(p.Steps, &v1.ThreadSetupStep{
			Kind: v1.ThreadSetupStepKind(st.Kind), ProjectId: st.ProjectID, ProjectName: st.ProjectName, Ref: st.Ref, Branch: st.Branch,
			Status: v1.ThreadSetupStepStatus(st.Status), StartedAt: timestamp(st.StartedAt), EndedAt: timestamp(st.EndedAt),
			Error: st.Error, Warning: st.Warning, RefAt: timestamp(st.RefAt), Existing: st.Existing,
		})
	}
	return p
}

// RetrySetup runs a failed or cancelled setup again.
func (h *Thread) RetrySetup(ctx context.Context, id, byThreadID string) (*v1.Thread, error) {
	s, err := h.store.RetrySetup(askedBy(ctx, byThreadID), id)
	if err != nil {
		return nil, threadError(err)
	}
	return threadToProto(s), nil
}

// CancelSetup stops a running setup and removes what it made.
func (h *Thread) CancelSetup(ctx context.Context, id string) (*command.CancelThreadSetupResult, error) {
	s, kept, err := h.store.CancelSetup(ctx, id)
	if err != nil {
		return nil, threadError(err)
	}
	return &command.CancelThreadSetupResult{Thread: threadToProto(s), KeptWorktrees: kept}, nil
}

// DiscardSetup undoes a send whose setup did not finish.
func (h *Thread) DiscardSetup(ctx context.Context, id string) (*command.DiscardThreadSetupResult, error) {
	d, err := h.store.DiscardSetup(ctx, id)
	if err != nil {
		return nil, threadError(err)
	}
	res := &command.DiscardThreadSetupResult{DraftJSON: d.DraftJSON, Error: d.Error, KeptWorktrees: d.Kept}
	if d.First != nil {
		res.First = setupMessageToProto(*d.First)
	}
	for _, q := range d.Queued {
		res.Queued = append(res.Queued, setupMessageToProto(q))
	}
	return res, nil
}

func setupMessageToProto(m thread.SetupMessage) *v1.ThreadSetupMessage {
	return &v1.ThreadSetupMessage{Text: m.Text, ComposerText: m.ComposerText, Attachments: m.Attachments}
}
