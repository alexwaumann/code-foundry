package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// ArtifactResources is the read-only portion of the shared SDK provider.
type ArtifactResources interface {
	ReadArtifactResource(ctx context.Context, name, args string, fields ...string) plugin.ResourceSnapshot
	PrefetchArtifactResource(ctx context.Context, name, args string) error
	WatchArtifactResource(ctx context.Context, viewer, name, args string, fields ...string) (<-chan plugin.ResourceSnapshot, error)
}

func (h *Page) WithResources(provider ArtifactResources) *Page {
	h.resources = provider
	return h
}

func (h *Page) beginResource(ctx context.Context, q *v1.ArtifactResourceQuery, watch bool) (page.ArtifactDocument, context.Context, func(), error) {
	doc := page.ArtifactDocument{Path: q.GetPath(), ArtifactID: q.GetArtifactId(), DocumentID: q.GetDocumentId()}
	if !plugin.ArtifactRead(q.GetResource(), watch) {
		return doc, nil, nil, connect.NewError(connect.CodeInvalidArgument, errors.New("unavailable artifact resource"))
	}
	if h.resources == nil {
		return doc, nil, nil, connect.NewError(connect.CodeUnimplemented, nil)
	}
	active, release, err := h.store.BeginArtifactUse(ctx, doc)
	if err != nil {
		return doc, nil, nil, pageError(err)
	}
	return doc, active, release, nil
}

func (h *Page) ReadArtifactResource(ctx context.Context, req *connect.Request[v1.ReadArtifactResourceRequest]) (*connect.Response[v1.ReadArtifactResourceResponse], error) {
	q := req.Msg.Query
	doc, active, release, err := h.beginResource(ctx, q, false)
	if err != nil {
		return nil, err
	}
	defer release()
	if q.Prefetch {
		if err := h.resources.PrefetchArtifactResource(active, q.Resource, q.ArgsJson); err != nil {
			return nil, pageReadError(err)
		}
		return connect.NewResponse(&v1.ReadArtifactResourceResponse{}), nil
	}
	read := active
	if open, ok := h.store.HeldArtifact(doc, q.ViewId); ok {
		read = plugin.WithOpenPage(active, open)
	}
	result := h.resources.ReadArtifactResource(read, q.Resource, q.ArgsJson, q.Select...)
	if err := h.store.CheckArtifactUse(active, doc); err != nil {
		return nil, pageError(err)
	}
	if result.Err != nil {
		return nil, pageReadError(result.Err)
	}
	return connect.NewResponse(&v1.ReadArtifactResourceResponse{DataJson: string(result.Data)}), nil
}

// HoldArtifact keeps one view of a page open until the window closes it or the page's trust
// ends.
func (h *Page) HoldArtifact(ctx context.Context, req *connect.Request[v1.HoldArtifactRequest], stream *connect.ServerStream[v1.HoldArtifactResponse]) error {
	q := req.Msg
	active, release, err := h.store.HoldArtifact(ctx, page.ArtifactDocument{Path: q.Path, ArtifactID: q.ArtifactId, DocumentID: q.DocumentId}, q.ViewId)
	if err != nil {
		return pageError(err)
	}
	defer release()
	if err := stream.Send(&v1.HoldArtifactResponse{}); err != nil {
		return err
	}
	beat := newHeartbeat(0)
	defer beat.Stop()
	for {
		select {
		case <-active.Done():
			return pageError(context.Cause(active))
		case <-beat.C():
			if err := stream.Send(&v1.HoldArtifactResponse{Heartbeat: &v1.StreamHeartbeat{}}); err != nil {
				return err
			}
			beat.Reset()
		}
	}
}

func (h *Page) WatchArtifactResource(ctx context.Context, req *connect.Request[v1.WatchArtifactResourceRequest], stream *connect.ServerStream[v1.ArtifactResource]) error {
	q := req.Msg.Query
	doc, active, release, err := h.beginResource(ctx, q, true)
	if err != nil {
		return err
	}
	defer release()
	ch, err := h.resources.WatchArtifactResource(active, doc.Viewer(q.ViewId), q.Resource, q.ArgsJson, q.Select...)
	if err != nil {
		return pageReadError(err)
	}
	if err := stream.Send(nil); err != nil {
		return err
	}
	beat := newHeartbeat(0)
	defer beat.Stop()
	for {
		out := &v1.ArtifactResource{}
		select {
		case <-active.Done():
			return pageError(context.Cause(active))
		case <-beat.C():
			out.Heartbeat = &v1.StreamHeartbeat{}
		case result, ok := <-ch:
			if cause := context.Cause(active); cause != nil {
				return pageError(cause)
			}
			if !ok {
				return nil
			}
			if err := h.store.CheckArtifactUse(active, doc); err != nil {
				return pageError(err)
			}
			if result.Err != nil {
				out.Error, out.Code = plugin.PageErrorText(result.Err), string(plugin.ReadErrorCode(result.Err))
			} else {
				out.DataJson = string(result.Data)
			}
		}
		beat.Reset()
		if err := stream.Send(out); err != nil {
			return err
		}
	}
}
