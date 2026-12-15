package api

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"path/filepath"
	"sync"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// ArtifactActor has the actions of a trusted HTML file, the same as a plugin's page has.
type ArtifactActor interface {
	ArtifactAction(name, args, caller string) (*plugin.PageAction, error)
}

func (h *Page) WithArtifactActions(a ArtifactActor) *Page {
	h.actions.actor = a
	return h
}

// An action lives on its original RPC, including while the host asks the
// user. A reply can only wake that call. It cannot supply replacement args,
// outlive the page's trust or run the command a second time.
type artifactActions struct {
	actor  ArtifactActor
	mu     sync.Mutex
	active map[string]map[string]*artifactAction
}

type artifactAction struct {
	id  string
	yes chan struct{}
}

// begin admits a call of the document. key is the same for two that would do the same.
func (a *artifactActions) begin(document, key string) (*artifactAction, func(), error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.active == nil {
		a.active = make(map[string]map[string]*artifactAction)
	}
	calls := a.active[document]
	if calls == nil {
		calls = make(map[string]*artifactAction)
		a.active[document] = calls
	}
	if calls[key] != nil || len(calls) >= 8 {
		return nil, nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("action already pending or too many active actions"))
	}
	slot := &artifactAction{yes: make(chan struct{})}
	calls[key] = slot
	return slot, func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		delete(calls, key)
		if len(calls) == 0 {
			delete(a.active, document)
		}
	}, nil
}

func (a *artifactActions) question(slot *artifactAction) string {
	a.mu.Lock()
	defer a.mu.Unlock()
	slot.id = rand.Text()
	return slot.id
}

func (slot *artifactAction) wait(ctx context.Context) error {
	select {
	case <-ctx.Done():
		return pageError(context.Cause(ctx))
	case <-time.After(95 * time.Second):
		return connect.NewError(connect.CodeDeadlineExceeded, errors.New("confirmation timed out"))
	case <-slot.yes:
		return nil
	}
}

func (h *Page) ApproveArtifactAction(_ context.Context, req *connect.Request[v1.ApproveArtifactActionRequest]) (*connect.Response[v1.ApproveArtifactActionResponse], error) {
	h.actions.mu.Lock()
	defer h.actions.mu.Unlock()
	q := req.Msg
	for _, slot := range h.actions.active[q.DocumentId] {
		if q.ConfirmationId != "" && slot.id == q.ConfirmationId {
			slot.id = ""
			close(slot.yes)
			return connect.NewResponse(&v1.ApproveArtifactActionResponse{}), nil
		}
	}
	return nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("confirmation no longer available"))
}

func (h *Page) InvokeArtifactAction(ctx context.Context, req *connect.Request[v1.InvokeArtifactActionRequest], stream *connect.ServerStream[v1.ArtifactActionResponse]) error {
	q := req.Msg
	navigation := plugin.ArtifactNavigation(q.Command)
	if !navigation && !plugin.ArtifactAction(q.Command) {
		return connect.NewError(connect.CodeInvalidArgument, errors.New("unavailable artifact action"))
	}
	doc := page.ArtifactDocument{Path: q.Path, ArtifactID: q.ArtifactId, DocumentID: q.DocumentId}
	active, release, err := h.store.BeginArtifactUse(ctx, doc)
	if err != nil {
		return pageError(err)
	}
	defer release()
	caller := fmt.Sprintf("HTML artifact %q", filepath.Base(doc.Path))
	if navigation {
		return h.navigateArtifact(active, doc, caller, q, stream)
	}
	if h.actions.actor == nil {
		return connect.NewError(connect.CodeUnimplemented, nil)
	}
	action, err := h.actions.actor.ArtifactAction(q.Command, q.ArgsJson, caller)
	if err != nil {
		return pageCallError(err)
	}
	slot, finish, err := h.actions.begin(doc.DocumentID, action.Key())
	if err != nil {
		return err
	}
	defer finish()
	check := func() error { return h.store.CheckArtifactUse(active, doc) }
	res, err := action.Run(active)
	if asked := res.Question; err == nil && asked != nil {
		if err := check(); err != nil {
			return pageError(err)
		}
		question := &v1.FrontendConfirmation{
			Id: h.actions.question(slot), Caller: asked.Caller,
			Title: asked.Title, Message: asked.Message, Label: asked.Label, Tone: asked.Tone,
		}
		if err := stream.Send(&v1.ArtifactActionResponse{Value: &v1.ArtifactActionResponse_Question{Question: question}}); err != nil {
			return err
		}
		if err := slot.wait(active); err != nil {
			return err
		}
		if err := check(); err != nil {
			return pageError(err)
		}
		res, err = asked.Yes.Run(active)
	}
	if err := check(); err != nil {
		return pageError(err)
	}
	// Never expose a registry error, log message, or second-stage question to
	// the document. A write that already ran must not be automatically retried.
	if errors.Is(err, plugin.ErrInvalidArgument) {
		return connect.NewError(connect.CodeInvalidArgument, errors.New("invalid artifact action arguments"))
	}
	if err != nil || res.ExitCode != 0 {
		return connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("%s could not complete", q.Command))
	}
	data := "null"
	if res.Data != nil {
		data = string(res.Data)
	}
	return stream.Send(&v1.ArtifactActionResponse{Value: &v1.ArtifactActionResponse_DataJson{DataJson: data}})
}
