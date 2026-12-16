package api

import (
	"context"
	"errors"
	"time"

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

// WatchFrontendResources is everything that one mounted page watches.
func (h *Plugin) WatchFrontendResources(ctx context.Context, req *connect.Request[v1.WatchFrontendResourcesRequest], stream *connect.ServerStream[v1.WatchFrontendResourcesResponse]) error {
	if err := h.needSurfaces(); err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	q := req.Msg
	w, err := h.surfaces.WatchFrontendResources(ctx, plugin.FrontendCall{Instance: q.Instance, Version: q.Version, Binding: q.Binding}, q.Session)
	if err != nil {
		return pageReadError(err)
	}
	return sendPageWatches(w, h.beat, func() error { return nil }, func(values []*v1.PageWatchValue, beat *v1.StreamHeartbeat) error {
		return stream.Send(&v1.WatchFrontendResourcesResponse{Values: values, Heartbeat: beat})
	})
}

// ChangePageWatches serves both kinds of page: the session is the stream's, which its window
// opened for the page after the checks for that kind.
func (h *Plugin) ChangePageWatches(_ context.Context, req *connect.Request[v1.ChangePageWatchesRequest]) (*connect.Response[v1.ChangePageWatchesResponse], error) {
	if err := h.needSurfaces(); err != nil {
		return nil, err
	}
	start := make([]plugin.PageWatch, len(req.Msg.Start))
	for i, w := range req.Msg.Start {
		start[i] = plugin.PageWatch{ID: w.Id, Resource: w.Resource, ArgsJSON: w.ArgsJson, Select: w.Select}
	}
	if err := h.surfaces.ChangePageWatches(req.Msg.Session, start, req.Msg.End); err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.ChangePageWatchesResponse{}), nil
}

// sendPageWatches sends what w has to tell until it is over, after an empty message. allowed is
// asked before each one with values, and its error ends the stream.
func sendPageWatches(w *plugin.PageWatches, every time.Duration, allowed func() error, send func([]*v1.PageWatchValue, *v1.StreamHeartbeat) error) error {
	if err := send(nil, nil); err != nil {
		return err
	}
	beat := newHeartbeat(every)
	defer beat.Stop()
	for {
		var values []*v1.PageWatchValue
		var alive *v1.StreamHeartbeat
		select {
		case <-w.Over():
			return allowed()
		case <-beat.C():
			alive = &v1.StreamHeartbeat{}
		case <-w.Changed():
			for _, v := range w.Take() {
				value := &v1.PageWatchValue{Id: v.ID, Refused: v.Refused}
				if v.Err != nil {
					value.Error, value.Code = plugin.PageErrorText(v.Err), string(plugin.ReadErrorCode(v.Err))
				} else {
					value.DataJson = string(v.Data)
				}
				values = append(values, value)
			}
			if len(values) == 0 {
				continue
			}
			if err := allowed(); err != nil {
				return err
			}
		}
		beat.Reset()
		if err := send(values, alive); err != nil {
			return err
		}
	}
}
