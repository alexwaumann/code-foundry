package api

import (
	"cmp"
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
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ArtifactActor has the actions and the navigations of a trusted HTML file, the same as a
// plugin's page has.
type ArtifactActor interface {
	ArtifactAction(name, args, caller, thread string, yes bool) (*plugin.PageAction, error)
	// PageAct is ArtifactAction for a page's act on CommandService.Invoke (page_act.go).
	PageAct(name, args, caller, thread string, yes bool) (*plugin.PageAction, error)
	// WithoutGesture is the refusal of a page's plugin command that came with no click or key
	// press.
	WithoutGesture(name string) error
}

// LiveThread reports whether a thread is there and not archived: one a page may act for.
type LiveThread func(ctx context.Context, id string) bool

// WithArtifactActions has a's actions run for the pages, each in the thread that the window
// says it acts for while live says it is one.
func (h *Page) WithArtifactActions(a ArtifactActor, live LiveThread) *Page {
	h.actions.actor, h.actions.live = a, live
	return h
}

// An action lives on its original RPC, including while the host asks the
// user. A reply can only wake that call. It cannot supply replacement args,
// outlive the page's trust or run the command a second time. An edit of the
// page ends its open question, and not an action that has begun.
type artifactActions struct {
	actor  ArtifactActor
	live   LiveThread
	mu     sync.Mutex
	active map[string]map[string]*artifactAction
}

type artifactAction struct {
	id  string
	yes chan struct{}
}

// begin admits a call of the document (a page in a frame is named by its path), until finish is called, which may be more than once.
// key is the same for two that would do the same.
func (a *artifactActions) begin(document, key string) (slot *artifactAction, finish func(), err error) {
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
	if calls[key] != nil {
		return nil, nil, pageCallError(fmt.Errorf("%w: %w", plugin.ErrFailedPrecondition, pageapi.Errorf(pageapi.Unavailable, "this action is already in progress")))
	}
	if len(calls) >= 8 {
		return nil, nil, pageCallError(fmt.Errorf("%w: %w", plugin.ErrFailedPrecondition, pageapi.Errorf(pageapi.TooMany, "too many pending actions")))
	}
	slot = &artifactAction{yes: make(chan struct{})}
	calls[key] = slot
	return slot, sync.OnceFunc(func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		delete(calls, key)
		if len(calls) == 0 {
			delete(a.active, document)
		}
	}), nil
}

func (a *artifactActions) question(slot *artifactAction) string {
	a.mu.Lock()
	defer a.mu.Unlock()
	slot.id = rand.Text()
	return slot.id
}

// thread is the one a page acts for: id, unless the daemon does not know it or it is archived or
// removed, which a page of it is not refused for: it acts for no thread then.
func (a *artifactActions) thread(ctx context.Context, id string) string {
	if id == "" || a.live == nil || !a.live(ctx, id) {
		return ""
	}
	return id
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
	for _, slot := range h.actions.active[cmp.Or(q.DocumentId, q.Path)] {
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
	if !plugin.ArtifactAction(q.Command) {
		return pageCallError(fmt.Errorf("%w: %q is no action that a page has", plugin.ErrInvalidArgument, q.Command))
	}
	doc := page.ArtifactDocument{Path: q.Path, ArtifactID: q.ArtifactId, DocumentID: q.DocumentId}
	active, release, err := h.store.BeginArtifactUse(ctx, doc)
	if err != nil {
		return pageError(err)
	}
	defer release()
	if h.actions.actor == nil {
		return connect.NewError(connect.CodeUnimplemented, nil)
	}
	action, err := h.actions.actor.ArtifactAction(q.Command, q.ArgsJson, fmt.Sprintf("Page %q", filepath.Base(doc.Path)), h.actions.thread(ctx, q.ThreadId), q.Yes)
	if err != nil {
		return pageCallError(err)
	}
	slot, finish, err := h.actions.begin(cmp.Or(doc.DocumentID, doc.Path), action.Key())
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
		asked.ID = h.actions.question(slot)
		if err := stream.Send(&v1.ArtifactActionResponse{Result: pageActionResult(res)}); err != nil {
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
	if cause := context.Cause(active); err != nil && cause != nil {
		return pageError(cause) // the end of the page's trust stopped it
	}
	if err != nil {
		return pageCallError(err)
	}
	finish() // whoever has the result may do it again at once
	out := pageActionResult(res)
	if check() != nil {
		// It is done, and the user is told so. The page that asked is not there any more, or not
		// trusted, and what it would have got is for no other.
		out.DataJson = ""
	}
	return stream.Send(&v1.ArtifactActionResponse{Result: out})
}
