package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// pageCallError is a failed call of a page: pluginError in the words for a page.
func pageCallError(err error) *connect.Error {
	return connect.NewError(connect.CodeOf(pluginError(err)), errors.New(plugin.PageErrorText(err)))
}

// pageReadError is a failed read or watch of a page, with the code for the page as a detail.
func pageReadError(err error) error {
	out := pageCallError(err)
	if d, derr := connect.NewErrorDetail(&v1.PageReadFailure{Code: string(plugin.ReadErrorCode(err))}); derr == nil {
		out.AddDetail(d)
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
	ch, err := h.surfaces.WatchFrontendResource(ctx, plugin.FrontendCall{Instance: q.Instance, Version: q.Version, Binding: q.Binding, Command: q.Resource, ArgsJSON: q.ArgsJson, Select: q.Select, ReadOnly: true})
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
				msg.Error, msg.Code = plugin.PageErrorText(ev.Err), string(plugin.ReadErrorCode(ev.Err))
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
