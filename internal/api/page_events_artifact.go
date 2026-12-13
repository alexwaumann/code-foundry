package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/page"
)

func (h *Page) WithEvents(events *Events) *Page {
	h.events = events
	return h
}

var artifactEventSources = ArtifactEventSources()

// WatchArtifactEvents joins the existing hub before taking a snapshot. A
// reconnect always starts from the current state. The hub handles backpressure
// and resyncs exactly as for a plugin, with no per-document event history.
func (h *Page) WatchArtifactEvents(ctx context.Context, req *connect.Request[v1.WatchArtifactEventsRequest], stream *connect.ServerStream[v1.ArtifactEvent]) error {
	q := req.Msg
	src, ok := artifactEventSources[q.Source]
	kind, known := pluginSources[q.Source]
	if !ok || !known {
		return connect.NewError(connect.CodeInvalidArgument, errors.New("unknown artifact event source"))
	}
	if h.events == nil {
		return connect.NewError(connect.CodeUnimplemented, nil)
	}
	doc := page.ArtifactDocument{Path: q.Path, ArtifactID: q.ArtifactId, DocumentID: q.DocumentId}
	active, release, err := h.store.BeginArtifactUse(ctx, doc, src.Group)
	if err != nil {
		return pageError(err)
	}
	defer release()
	sources := selectSources(h.events.sources(), []v1.EventSource{kind})
	if len(sources) != 1 || sources[0].kind() != kind {
		return connect.NewError(connect.CodeFailedPrecondition, errors.New("event source unavailable"))
	}
	// Even when all initial variants are filtered out, flush the headers.
	if err := stream.Send(nil); err != nil {
		return err
	}
	beat := newHeartbeat(h.events.beat)
	defer beat.Stop()
	err = h.events.stream(active, sources, 0, streamOut{beat: beat.C(), send: func(k v1.EventSource, ev *v1.Event, snapshot bool) error {
		if active.Err() != nil {
			return active.Err()
		}
		if ev.GetHeartbeat() != nil {
			beat.Reset()
			return stream.Send(&v1.ArtifactEvent{Heartbeat: &v1.StreamHeartbeat{}})
		}
		if k != kind {
			return nil
		}
		raw, err := src.encode(ev)
		if err != nil {
			return connect.NewError(connect.CodeInternal, err)
		}
		if raw == nil {
			return nil
		}
		if len(raw) > 2<<20 {
			return connect.NewError(connect.CodeResourceExhausted, errors.New("artifact event exceeds 2 MiB"))
		}
		if err := h.store.CheckArtifactUse(active, doc, src.Group); err != nil {
			return pageError(err)
		}
		beat.Reset()
		return stream.Send(&v1.ArtifactEvent{EventJson: string(raw), Snapshot: snapshot})
	}})
	if cause := context.Cause(active); cause != nil {
		return pageError(cause)
	}
	return err
}
