package api

import (
	"context"
	"errors"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// PageData implements codefoundryv1connect.DataServiceHandler: the watches of the pages that the
// window shows, of either kind. An HTML page's are checked by the page store, a plugin's by its
// mount, and the stream's session then serves Change and Settle for both.
type PageData struct {
	pages   *Page
	plugins *Plugin
}

var _ codefoundryv1connect.DataServiceHandler = (*PageData)(nil)

// NewPageData returns a DataService handler over the two services that know each kind of page.
func NewPageData(pages *Page, plugins *Plugin) *PageData {
	return &PageData{pages: pages, plugins: plugins}
}

// Route mounts the service.
func (h *PageData) Route(opts ...connect.HandlerOption) Route {
	path, handler := codefoundryv1connect.NewDataServiceHandler(h, opts...)
	return Route{Path: path, Handler: handler}
}

// errNotWindow refuses a page's call to anyone but the window: only the window shows pages, so
// a page named by anyone else is not on screen.
var errNotWindow = connect.NewError(connect.CodePermissionDenied, errors.New("only the app's window calls for the pages it shows"))

// windowPage is the page that ref names, heard only from the window's credential: an HTML page's
// document or a plugin's mounted page, one of the two. An HTML page's path is expanded here,
// once, so that its trust, storage, watches and views are all keyed by the resolved path.
func (h *Page) windowPage(ctx context.Context, ref *v1.PageRef) (*page.ArtifactDocument, *plugin.FrontendCall, error) {
	if !capability.CallerFromContext(ctx).Window {
		return nil, nil, errNotWindow
	}
	switch p := ref.GetPage().(type) {
	case *v1.PageRef_Html:
		return &page.ArtifactDocument{Path: h.path(p.Html.GetPath()), ArtifactID: p.Html.GetArtifactId(), DocumentID: p.Html.GetDocumentId()}, nil, nil
	case *v1.PageRef_Plugin:
		q := p.Plugin
		return nil, &plugin.FrontendCall{Instance: q.GetInstance(), Version: q.GetVersion(), Binding: q.GetBinding(), Window: true, Tab: q.GetTabId()}, nil
	}
	return nil, nil, connect.NewError(connect.CodeInvalidArgument, errors.New("no page named"))
}

// Watch is everything that one view of a page watches, for as long as the page is on screen: for
// an HTML page, while it is trusted and the same.
func (h *PageData) Watch(ctx context.Context, req *connect.Request[v1.WatchDataRequest], stream *connect.ServerStream[v1.WatchDataResponse]) error {
	doc, mounted, err := h.pages.windowPage(ctx, req.Msg.GetPage())
	if err != nil {
		return err
	}
	send := func(m pageWatchMessage) error {
		return stream.Send(&v1.WatchDataResponse{Values: m.values, Heartbeat: m.beat, Number: m.number, Later: m.later})
	}
	start := pageWatches(req.Msg.GetStart())
	if doc != nil {
		defer h.pages.sessions.hold(req.Msg.GetSession(), htmlWho(*doc))()
		return h.pages.watchData(ctx, *doc, req.Msg.GetSession(), start, send)
	}
	defer h.pages.sessions.hold(req.Msg.GetSession(), pluginWho(*mounted))()
	return h.plugins.watchData(ctx, *mounted, req.Msg.GetSession(), start, send)
}

// Change serves both kinds of page: the session is the stream's, which the window opened for the
// page after the checks for its kind.
func (h *PageData) Change(ctx context.Context, req *connect.Request[v1.ChangeDataRequest]) (*connect.Response[v1.ChangeDataResponse], error) {
	if !capability.CallerFromContext(ctx).Window {
		return nil, errNotWindow
	}
	if err := h.plugins.needSurfaces(); err != nil {
		return nil, err
	}
	if err := h.plugins.surfaces.ChangePageWatches(req.Msg.Session, pageWatches(req.Msg.Start), req.Msg.End); err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.ChangeDataResponse{}), nil
}

// pageWatches are the watches that a request starts, in the store's words.
func pageWatches(ws []*v1.PageWatch) []plugin.PageWatch {
	start := make([]plugin.PageWatch, len(ws))
	for i, w := range ws {
		start[i] = plugin.PageWatch{ID: w.Id, Resource: w.Resource, ArgsJSON: w.ArgsJson, Select: w.Select}
	}
	return start
}

// Settle serves both kinds of page, as Change does.
func (h *PageData) Settle(ctx context.Context, req *connect.Request[v1.SettleDataRequest]) (*connect.Response[v1.SettleDataResponse], error) {
	if !capability.CallerFromContext(ctx).Window {
		return nil, errNotWindow
	}
	if err := h.plugins.needSurfaces(); err != nil {
		return nil, err
	}
	var began time.Time
	if req.Msg.Began != nil {
		began = req.Msg.Began.AsTime()
	}
	number, err := h.plugins.surfaces.SettlePageWatches(ctx, req.Msg.Session, began, req.Msg.Action)
	if err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.SettleDataResponse{Number: number}), nil
}

// pageCallError is a failed read, watch, action or navigation of a page: pluginError in the
// words for a page, with the code for the page as a detail.
func pageCallError(err error) error {
	e := saying(connect.NewError(connect.CodeOf(pluginError(err)), errors.New(plugin.PageErrorText(err))), plugin.ReadErrorCode(err))
	if errors.Is(err, plugin.ErrNotRun) {
		if d, derr := connect.NewErrorDetail(&v1.PageCallNotRun{}); derr == nil {
			e.AddDetail(d)
		}
	}
	return e
}

// watchData is what one view of an HTML page watches, while the page is trusted and the same.
func (h *Page) watchData(ctx context.Context, doc page.ArtifactDocument, session string, start []plugin.PageWatch, send func(pageWatchMessage) error) error {
	if h.resources == nil {
		return connect.NewError(connect.CodeUnimplemented, nil)
	}
	active, release, err := h.store.BeginArtifactUse(ctx, doc)
	if err != nil {
		return pageError(err)
	}
	defer release()
	if active, err = h.withOwners(active, doc); err != nil {
		return pageError(err)
	}
	w, err := h.resources.WatchArtifactResources(active, session)
	if err != nil {
		return pageCallError(err)
	}
	w.Start(start)
	return sendPageWatches(w, 0, func() error {
		if cause := context.Cause(active); cause != nil {
			return pageError(cause)
		}
		if err := h.store.CheckArtifactUse(active, doc); err != nil {
			return pageError(err)
		}
		return nil
	}, send)
}

// watchData is what one mounted page of a plugin watches.
func (h *Plugin) watchData(ctx context.Context, call plugin.FrontendCall, session string, start []plugin.PageWatch, send func(pageWatchMessage) error) error {
	if err := h.needSurfaces(); err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	w, err := h.surfaces.WatchFrontendResources(ctx, call, session)
	if err != nil {
		return pageCallError(err)
	}
	w.Start(start)
	return sendPageWatches(w, h.beat, func() error { return nil }, send)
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
