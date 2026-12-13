package api

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// ArtifactResources is the read-only portion of the shared SDK provider.
type ArtifactResources interface {
	ReadArtifactResource(ctx context.Context, name, args string) plugin.ResourceSnapshot
	WatchArtifactResource(ctx context.Context, documentID, name, args string) (<-chan plugin.ResourceSnapshot, error)
}

func (h *Page) WithResources(provider ArtifactResources) *Page {
	h.resources = provider
	return h
}

type artifactRead struct {
	doc   page.ArtifactDocument
	group string
}

func (h *Page) beginResource(ctx context.Context, q *v1.ArtifactResourceQuery, watch bool) (artifactRead, context.Context, func(), error) {
	group, err := plugin.ArtifactReadGroup(q.GetResource(), watch)
	if err != nil {
		return artifactRead{}, nil, nil, pluginError(err)
	}
	read := artifactRead{group: group, doc: page.ArtifactDocument{Path: q.GetPath(), ArtifactID: q.GetArtifactId(), DocumentID: q.GetDocumentId()}}
	if h.resources == nil {
		return read, nil, nil, connect.NewError(connect.CodeUnimplemented, nil)
	}
	active, release, err := h.store.BeginArtifactUse(ctx, read.doc, read.group)
	if err != nil {
		return read, nil, nil, pageError(err)
	}
	return read, active, release, nil
}

func (h *Page) ReadArtifactResource(ctx context.Context, req *connect.Request[v1.ReadArtifactResourceRequest]) (*connect.Response[v1.ReadArtifactResourceResponse], error) {
	q := req.Msg.Query
	read, active, release, err := h.beginResource(ctx, q, false)
	if err != nil {
		return nil, err
	}
	defer release()
	result := h.resources.ReadArtifactResource(active, q.Resource, q.ArgsJson)
	if err := h.store.CheckArtifactUse(active, read.doc, read.group); err != nil {
		return nil, pageError(err)
	}
	if result.Err != nil {
		return nil, pluginError(result.Err)
	}
	return connect.NewResponse(&v1.ReadArtifactResourceResponse{DataJson: string(result.Data)}), nil
}

func (h *Page) WatchArtifactResource(ctx context.Context, req *connect.Request[v1.WatchArtifactResourceRequest], stream *connect.ServerStream[v1.ArtifactResource]) error {
	q := req.Msg.Query
	read, active, release, err := h.beginResource(ctx, q, true)
	if err != nil {
		return err
	}
	defer release()
	ch, err := h.resources.WatchArtifactResource(active, read.doc.DocumentID, q.Resource, q.ArgsJson)
	if err != nil {
		return pluginError(err)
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
			if err := h.store.CheckArtifactUse(active, read.doc, read.group); err != nil {
				return pageError(err)
			}
			if result.Err != nil {
				out.Error = result.Err.Error()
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
