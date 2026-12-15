package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// ReadResource reuses the projections, caches and refresh policies of the
// application. A resource read never forces a remote refresh. TEMPORARY: each case moves
// to a provider in internal/pageop, as pr.branch did.
func (h *Gh) ReadResource(ctx context.Context, q plugin.ResourceQuery) (json.RawMessage, error) {
	switch q.Name {
	case "pr.diff", "pr.file":
		return h.readPRSource(ctx, q)
	case "pr.viewer":
		return gitHubJSON(h.GetViewer(ctx, connect.NewRequest(&v1.GetViewerRequest{})))
	case "pr.dashboard":
		return gitHubJSON(h.GetDashboard(ctx, connect.NewRequest(&v1.GetDashboardRequest{WatchProjects: q.Projects})))
	case "pr.detail":
		return gitHubJSON(h.GetPullRequestDetail(ctx, connect.NewRequest(&v1.GetPullRequestDetailRequest{RepoSlug: q.Repo, Number: q.Number})))
	case "pr.reviewers":
		return gitHubJSON(h.ListReviewerCandidates(ctx, connect.NewRequest(&v1.ListReviewerCandidatesRequest{RepoSlug: q.Repo, Number: q.Number, Query: q.Query})))
	default:
		return nil, fmt.Errorf("unknown resource %q", q.Name)
	}
}

// gitHubJSON is an answer of h as a page gets it. TEMPORARY, with ReadResource.
func gitHubJSON[T any, M interface {
	*T
	proto.Message
}](res *connect.Response[T], err error) (json.RawMessage, error) {
	msg, err := pageop.GitHub(res, err)
	if err != nil {
		return nil, err
	}
	return plugin.ProtoJSON(M(msg))
}

// pageReadError is a failed read or watch of a page, with the code for the page as a detail.
func pageReadError(err error) error {
	out := pluginError(err)
	var ce *connect.Error
	if errors.As(out, &ce) {
		if d, derr := connect.NewErrorDetail(&v1.PageReadFailure{Code: string(plugin.ReadErrorCode(err))}); derr == nil {
			ce.AddDetail(d)
		}
	}
	return out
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
		return pageReadError(err)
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
				msg.Error, msg.Code = ev.Err.Error(), string(plugin.ReadErrorCode(ev.Err))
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
