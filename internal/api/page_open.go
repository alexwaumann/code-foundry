package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/store/page"
)

// Open is one page that is shown: a self-contained page's document, one view of an HTML page
// held while it is shown, or a plugin's view. Only the window opens an HTML page; a plugin's view
// is also open to the CLI and a thread (plugin check), and what they get from it names no page
// that the other Page RPCs take from them.
func (h *Page) Open(ctx context.Context, req *connect.Request[v1.OpenPageRequest], stream *connect.ServerStream[v1.OpenPageResponse]) error {
	switch p := req.Msg.GetPage().(type) {
	case *v1.OpenPageRequest_Html:
		if !capability.CallerFromContext(ctx).Window {
			return errNotWindow
		}
		if p.Html.GetViewId() == "" {
			return h.sendDocument(ctx, p.Html, stream)
		}
		return h.holdView(ctx, p.Html, stream)
	case *v1.OpenPageRequest_Plugin:
		if h.plugins == nil {
			return connect.NewError(connect.CodeUnimplemented, errors.New("surfaces are not served here"))
		}
		return h.plugins.openSurface(ctx, p.Plugin, stream)
	}
	return connect.NewError(connect.CodeInvalidArgument, errors.New("no page named"))
}

// sendDocument sends a self-contained page's access with the exact bytes of its document.
func (h *Page) sendDocument(ctx context.Context, q *v1.OpenHtmlPage, stream *connect.ServerStream[v1.OpenPageResponse]) error {
	if q.GetDocumentId() == "" {
		return connect.NewError(connect.CodeInvalidArgument, errors.New("a page's document_id, or a view_id to hold the view"))
	}
	a, doc, err := h.store.OpenArtifact(ctx, h.path(q.GetPath()), q.GetDocumentId())
	if err != nil {
		return pageError(err)
	}
	return stream.Send(&v1.OpenPageResponse{Update: &v1.OpenPageResponse_Html{Html: &v1.OpenedHtmlPage{Page: PageAccessProto(a), ArtifactHtml: doc}}})
}

// holdView keeps one view of a page open until the window closes it or the page's trust ends.
func (h *Page) holdView(ctx context.Context, q *v1.OpenHtmlPage, stream *connect.ServerStream[v1.OpenPageResponse]) error {
	active, release, err := h.store.HoldArtifact(ctx, page.ArtifactDocument{Path: h.path(q.GetPath()), ArtifactID: q.GetArtifactId(), DocumentID: q.GetDocumentId()}, q.GetViewId())
	if err != nil {
		return pageError(err)
	}
	defer release()
	if err := stream.Send(&v1.OpenPageResponse{Update: &v1.OpenPageResponse_Html{Html: &v1.OpenedHtmlPage{}}}); err != nil {
		return err
	}
	beat := newHeartbeat(0)
	defer beat.Stop()
	for {
		select {
		case <-ctx.Done():
			// The hold lasts a moment more, for the window that holds it again (HoldArtifact).
			return nil
		case <-active.Done():
			return pageError(context.Cause(active))
		case <-beat.C():
			if err := stream.Send(&v1.OpenPageResponse{Update: &v1.OpenPageResponse_Heartbeat{Heartbeat: &v1.StreamHeartbeat{}}}); err != nil {
				return err
			}
			beat.Reset()
		}
	}
}
