package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// ReadResource reuses the projections, caches and refresh policies of the
// application. A resource read never forces a remote refresh. The SDK has
// plain JSON types for exactly these response schemas.
func (h *Gh) ReadResource(ctx context.Context, q plugin.ResourceQuery) (json.RawMessage, error) {
	switch q.Name {
	case "pr.diff", "pr.file":
		return h.readPRSource(ctx, q)
	case "pr.viewer":
		return resourceJSON(h.GetViewer(ctx, connect.NewRequest(&v1.GetViewerRequest{})))
	case "pr.dashboard":
		return resourceJSON(h.GetDashboard(ctx, connect.NewRequest(&v1.GetDashboardRequest{WatchProjects: q.Projects})))
	case "pr.branch":
		return resourceJSON(h.GetBranchPullRequests(ctx, connect.NewRequest(&v1.GetBranchPullRequestsRequest{RepoSlug: q.Repo, HeadRef: q.Branch})))
	case "pr.detail":
		return resourceJSON(h.GetPullRequestDetail(ctx, connect.NewRequest(&v1.GetPullRequestDetailRequest{RepoSlug: q.Repo, Number: q.Number})))
	case "pr.reviewers":
		return resourceJSON(h.ListReviewerCandidates(ctx, connect.NewRequest(&v1.ListReviewerCandidatesRequest{RepoSlug: q.Repo, Number: q.Number, Query: q.Query})))
	default:
		return nil, fmt.Errorf("unknown resource %q", q.Name)
	}
}

func resourceJSON[T any, P interface {
	*T
	proto.Message
}](res *connect.Response[T], err error) (json.RawMessage, error) {
	if err != nil {
		return nil, err
	}
	raw, err := (protojson.MarshalOptions{EmitDefaultValues: true}).Marshal(P(res.Msg))
	if err != nil {
		return nil, err
	}
	// protojson permits varying whitespace. Canonical spacing allows cheap
	// comparison before sending a large response across the WebKit bridge.
	var buf bytes.Buffer
	if err := json.Compact(&buf, raw); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// WatchFrontendResource binds a subscription to the document that opened
// it. A transient provider error does not close a live subscription.
func (h *Plugin) WatchFrontendResource(ctx context.Context, req *connect.Request[v1.WatchFrontendResourceRequest], stream *connect.ServerStream[v1.FrontendResource]) error {
	if err := h.needSurfaces(); err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	q := req.Msg
	ch, err := h.surfaces.WatchFrontendResource(ctx, plugin.FrontendCall{Instance: q.Instance, Version: q.Version, Binding: q.Binding, Command: q.Resource, ArgsJSON: q.ArgsJson, ReadOnly: true})
	if err != nil {
		return pluginError(err)
	}
	if err := stream.Send(nil); err != nil {
		return err
	}
	beat := newHeartbeat(h.beat)
	defer beat.Stop()
	for {
		msg := &v1.FrontendResource{}
		select {
		case <-ctx.Done():
			return nil
		case <-beat.C():
			msg.Heartbeat = &v1.StreamHeartbeat{}
		case ev, ok := <-ch:
			if !ok {
				return nil
			}
			if ev.Err != nil {
				msg.Error = ev.Err.Error()
			} else {
				msg.DataJson = string(ev.Data)
			}
		}
		beat.Reset()
		if err := stream.Send(msg); err != nil {
			return err
		}
	}
}
