package api

import (
	"context"
	"errors"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// pageCallError is a failed read, watch, action or navigation of a page: pluginError in the
// words for a page, with the code for the page as a detail.
func pageCallError(err error) error {
	return saying(connect.NewError(connect.CodeOf(pluginError(err)), errors.New(plugin.PageErrorText(err))), plugin.ReadErrorCode(err))
}

// WatchFrontendResources is everything that one mounted page watches.
func (h *Plugin) WatchFrontendResources(ctx context.Context, req *connect.Request[v1.WatchFrontendResourcesRequest], stream *connect.ServerStream[v1.WatchFrontendResourcesResponse]) error {
	if err := h.needSurfaces(); err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	q := req.Msg
	w, err := h.surfaces.WatchFrontendResources(ctx, plugin.FrontendCall{Instance: q.Instance, Version: q.Version, Binding: q.Binding,
		Window: capability.CallerFromContext(ctx).Window, Tab: windowTab(ctx, q.TabId)}, q.Session)
	if err != nil {
		return pageCallError(err)
	}
	return sendPageWatches(w, h.beat, func() error { return nil }, func(m pageWatchMessage) error {
		return stream.Send(&v1.WatchFrontendResourcesResponse{Values: m.values, Heartbeat: m.beat, Number: m.number, Later: m.later})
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

// SettlePageWatches serves both kinds of page, as ChangePageWatches does.
func (h *Plugin) SettlePageWatches(ctx context.Context, req *connect.Request[v1.SettlePageWatchesRequest]) (*connect.Response[v1.SettlePageWatchesResponse], error) {
	if err := h.needSurfaces(); err != nil {
		return nil, err
	}
	var began time.Time
	if req.Msg.Began != nil {
		began = req.Msg.Began.AsTime()
	}
	number, err := h.surfaces.SettlePageWatches(ctx, req.Msg.Session, began, req.Msg.Action)
	if err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.SettlePageWatchesResponse{Number: number}), nil
}

// pageWatchMessage is one on the stream of either kind of page. Each with values has a number,
// and so has one that was promised, whose values may be gone.
type pageWatchMessage struct {
	values []*v1.PageWatchValue
	later  []uint64
	beat   *v1.StreamHeartbeat
	number uint64
}

// sendPageWatches sends what w has to tell until it is over, after an empty message. allowed is
// asked before each one with values, and its error ends the stream.
func sendPageWatches(w *plugin.PageWatches, every time.Duration, allowed func() error, send func(pageWatchMessage) error) error {
	if err := send(pageWatchMessage{}); err != nil {
		return err
	}
	beat := newHeartbeat(every)
	defer beat.Stop()
	sent := uint64(0)
	for {
		var m pageWatchMessage
		select {
		case <-w.Over():
			return allowed()
		case <-beat.C():
			m.beat = &v1.StreamHeartbeat{}
		case <-w.Changed():
			values, later := w.Take()
			m.later = later
			for _, v := range values {
				value := &v1.PageWatchValue{Id: v.ID, Refused: v.Refused, DataJson: string(v.Data), Cleared: v.Cleared}
				if v.Err != nil {
					value.Error, value.Code = plugin.PageErrorText(v.Err), string(plugin.ReadErrorCode(v.Err))
				}
				m.values = append(m.values, value)
			}
			if m.number = w.Taken(); m.number == sent {
				continue
			}
			sent = m.number
			if err := allowed(); err != nil {
				return err
			}
		}
		beat.Reset()
		if err := send(m); err != nil {
			return err
		}
	}
}
