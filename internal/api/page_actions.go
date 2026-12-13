package api

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"path/filepath"
	"sync"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

func (h *Page) WithArtifactCommands(commands *command.Registry) *Page {
	h.actions.commands = commands
	return h
}

// An action lives on its original RPC, including while the host asks the
// user. A reply can only wake that call. It cannot supply replacement args,
// outlive the grant or run the command a second time.
type artifactActions struct {
	commands *command.Registry
	mu       sync.Mutex
	active   map[string]map[string]*artifactAction
}

type artifactAction struct {
	id  string
	yes chan struct{}
}

func (a *artifactActions) begin(document, name string, args any) (*artifactAction, func(), error) {
	raw, err := json.Marshal(args)
	if err != nil {
		return nil, nil, err
	}
	key := name + ":" + string(raw)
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
	group, navigation := plugin.ArtifactNavigationGroup(q.Command)
	if !navigation {
		var err error
		group, err = plugin.ArtifactActionGroup(q.Command)
		if err != nil {
			return pluginError(err)
		}
	}
	doc := page.ArtifactDocument{Path: q.Path, ArtifactID: q.ArtifactId, DocumentID: q.DocumentId}
	active, release, err := h.store.BeginArtifactUse(ctx, doc, group)
	if err != nil {
		return pageError(err)
	}
	defer release()
	caller := fmt.Sprintf("HTML artifact %q", filepath.Base(doc.Path))
	if navigation {
		return h.navigateArtifact(active, doc, group, caller, q, stream)
	}
	reg := h.actions.commands
	if reg == nil {
		return connect.NewError(connect.CodeUnimplemented, nil)
	}
	cmd, ok := reg.Get(q.Command)
	if !ok || cmd.Name != q.Command {
		return connect.NewError(connect.CodeFailedPrecondition, errors.New("artifact action unavailable"))
	}
	args, err := plugin.ArtifactActionArgs(cmd, q.ArgsJson)
	if err != nil {
		return pluginError(err)
	}
	slot, finish, err := h.actions.begin(doc.DocumentID, cmd.Name, args)
	if err != nil {
		return err
	}
	defer finish()
	run := func(approved bool) (command.Result, error) {
		runCtx, cancel := context.WithTimeout(active, 15*time.Second)
		defer cancel()
		return reg.Invoke(runCtx, command.Context{Origin: command.OriginPage}, cmd.Name, args, command.Confirmed(approved))
	}
	check := func() error { return h.store.CheckArtifactUse(active, doc, group) }
	res, err := run(false)
	var ce *command.ConfirmError
	if errors.As(err, &ce) && ce.Command == cmd.Name && len(ce.Args) == 0 && ce.Declined == nil {
		if err := check(); err != nil {
			return pageError(err)
		}
		question := &v1.FrontendConfirmation{
			Id: h.actions.question(slot), Caller: caller,
			Title: ce.Title, Message: ce.Message, Label: ce.Label, Tone: ce.Tone,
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
		maps.Copy(args, ce.Bind)
		res, err = run(true)
	}
	if err := check(); err != nil {
		return pageError(err)
	}
	// Never expose a registry error, log message, or second-stage question to
	// the document. A write that already ran must not be automatically retried.
	if errors.Is(err, command.ErrPageQuestionTooLong) {
		return connect.NewError(connect.CodeInvalidArgument, errors.New("the confirmation is too long to display in full. Shorten the action and try again"))
	}
	if errors.Is(err, command.ErrInvalidArgs) {
		return connect.NewError(connect.CodeInvalidArgument, errors.New("invalid artifact action arguments"))
	}
	if err != nil || res.ExitCode != 0 {
		return connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("%s could not complete", cmd.Name))
	}
	return stream.Send(&v1.ArtifactActionResponse{Value: &v1.ArtifactActionResponse_DataJson{DataJson: plugin.ArtifactActionData(cmd.Name, res)}})
}
