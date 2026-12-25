package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/shot"
	"github.com/alexwaumann/code-foundry/internal/sidebar"
	"github.com/alexwaumann/code-foundry/internal/theme"
)

// intentBuffer is each watcher's queue. Intents are rare and small; a watcher that falls
// this far behind misses intents rather than stalling emitters.
const intentBuffer = 32

// UI implements codefoundryv1connect.UiServiceHandler. Intents travel on the bus as
// command.IntentEvent, so the ui.* commands reach every watcher. PublishTheme
// records the GUI's active theme for the frame stylesheet (theme.Live), PublishThemeReport
// its contrast report on the user's themes (theme.Reports). WatchShots and PublishShot make
// the app's host the capturer of plugin surface shots (shot.Broker).
type UI struct {
	bus     *bus.Bus
	theme   *theme.Live
	reports *theme.Reports
	shots   *shot.Broker    // nil: WatchShots and PublishShot are unimplemented
	orders  *sidebar.Orders // nil: PublishSidebarOrder is unimplemented
	// published hears each theme theme.Live accepted; nil: nobody listens.
	published func(context.Context, theme.Frame)
}

var _ codefoundryv1connect.UiServiceHandler = (*UI)(nil)

// NewUI returns a UiService handler on b that publishes themes to live and theme reports
// to reports.
func NewUI(b *bus.Bus, live *theme.Live, reports *theme.Reports) *UI {
	return &UI{bus: b, theme: live, reports: reports}
}

// WithThemePublished calls fn with each theme PublishTheme accepts.
func (h *UI) WithThemePublished(fn func(context.Context, theme.Frame)) *UI {
	h.published = fn
	return h
}

// WithSidebar keeps the windows' sidebar orders (PublishSidebarOrder) in o.
func (h *UI) WithSidebar(o *sidebar.Orders) *UI {
	h.orders = o
	return h
}

// PublishSidebarOrder keeps a window's sidebar order for thread.next. Only the window's
// credential sends one: a page, a plugin or a thread has no sidebar to report, and the ids in
// it are of threads that they may not be shown.
func (h *UI) PublishSidebarOrder(ctx context.Context, req *connect.Request[v1.PublishSidebarOrderRequest]) (*connect.Response[v1.PublishSidebarOrderResponse], error) {
	if h.orders == nil {
		return nil, connect.NewError(connect.CodeUnimplemented, errors.New("this daemon keeps no sidebar order"))
	}
	if !capability.CallerFromContext(ctx).Window {
		return nil, connect.NewError(connect.CodePermissionDenied, errors.New("only the app's window reports its sidebar"))
	}
	m := req.Msg
	err := h.orders.Publish(m.GetClientId(), sidebar.Report{
		List: m.GetList(), Folded: m.GetFolded(), Waiting: m.GetWaiting(), Ember: m.GetEmber(), Done: m.GetDone(),
		Popup: m.GetPopup(), PopupSeq: m.GetPopupSeq(),
	})
	if errors.Is(err, sidebar.ErrUnknownWindow) {
		return nil, connect.NewError(connect.CodeNotFound, err)
	}
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.PublishSidebarOrderResponse{}), nil
}

// WithShots serves WatchShots and PublishShot from b.
func (h *UI) WithShots(b *shot.Broker) *UI {
	h.shots = b
	return h
}

// Route mounts the service. A message may be as large as a shot's PNG and a little more,
// no larger.
func (h *UI) Route(opts ...connect.HandlerOption) Route {
	opts = append(opts, connect.WithReadMaxBytes(shot.MaxPNG+1<<20))
	path, handler := codefoundryv1connect.NewUiServiceHandler(h, opts...)
	return Route{Path: path, Handler: handler}
}

// WatchIntents streams every intent emitted while the stream is open. Response headers
// are flushed as soon as the watcher is subscribed, so a client that has seen them
// counts toward an emitter's delivered total (command.BusEmitter).
func (h *UI) WatchIntents(ctx context.Context, _ *connect.Request[v1.WatchIntentsRequest], stream *connect.ServerStream[v1.UiIntent]) error {
	sub := bus.Subscribe[command.IntentEvent](h.bus, intentBuffer)
	defer sub.Close()
	if err := stream.Send(nil); err != nil {
		return err
	}
	for {
		select {
		case <-ctx.Done():
			return nil
		case ev, ok := <-sub.C():
			if !ok {
				return nil
			}
			if err := stream.Send(ev.Intent); err != nil {
				return err
			}
		}
	}
}

// PublishTheme makes the GUI's active theme the one GET /cf/v1/theme.css and /cf/v1/theme.json
// serve, and tells whoever WithThemePublished named. InvalidArgument when the id, scheme, a name or a value would not be safe in a
// stylesheet (theme.Frame.Check).
func (h *UI) PublishTheme(ctx context.Context, req *connect.Request[v1.PublishThemeRequest]) (*connect.Response[v1.PublishThemeResponse], error) {
	m := req.Msg
	f := theme.Frame{ID: m.GetId(), Scheme: m.GetScheme(), Vars: m.GetVars()}
	if err := h.theme.Publish(f); err != nil {
		return nil, connect.NewError(connect.CodeInvalidArgument, err)
	}
	if h.published != nil {
		h.published(ctx, f)
	}
	return connect.NewResponse(&v1.PublishThemeResponse{}), nil
}

// GetTheme answers with the theme /cf/v1/theme.json serves.
func (h *UI) GetTheme(context.Context, *connect.Request[v1.GetThemeRequest]) (*connect.Response[v1.GetThemeResponse], error) {
	f := h.theme.JSON()
	return connect.NewResponse(&v1.GetThemeResponse{Id: f.ID, Scheme: f.Scheme, Vars: f.Vars, Published: f.Published}), nil
}

// PublishThemeReport keeps the GUI's contrast report on each user theme it names, for
// theme save and theme list. InvalidArgument (and nothing kept) when any is refused
// (theme.Report.Check).
func (h *UI) PublishThemeReport(_ context.Context, req *connect.Request[v1.PublishThemeReportRequest]) (*connect.Response[v1.PublishThemeReportResponse], error) {
	reps := make([]theme.Report, len(req.Msg.GetReports()))
	for i, r := range req.Msg.GetReports() {
		reps[i] = theme.Report{ID: r.GetId(), Version: r.GetVersion()}
		for _, is := range r.GetIssues() {
			reps[i].Issues = append(reps[i].Issues, theme.ContrastIssue{
				Slot: is.GetSlot(), Against: is.GetAgainst(), Label: is.GetLabel(), Ratio: is.GetRatio(), Required: is.GetRequired(),
			})
		}
		for _, p := range r.GetStale() {
			reps[i].Stale = append(reps[i].Stale, theme.StalePin{Slot: p.GetSlot(), Pinned: p.GetPinned(), Basis: p.GetBasis(), Derived: p.GetDerived()})
		}
	}
	if err := h.reports.Publish(reps...); err != nil {
		return nil, connect.NewError(connect.CodeInvalidArgument, err)
	}
	return connect.NewResponse(&v1.PublishThemeReportResponse{}), nil
}

// errNoShots answers the shot RPCs on a daemon without a broker.
var errNoShots = connect.NewError(connect.CodeUnimplemented, errors.New("this daemon takes no screenshots"))

// WatchShots makes the caller the capturer of plugin surface shots until it leaves or
// another stream replaces it, and sends it each request. Headers go out once it is the
// capturer, so a host that has seen them can be asked.
func (h *UI) WatchShots(ctx context.Context, _ *connect.Request[v1.WatchShotsRequest], stream *connect.ServerStream[v1.ShotRequest]) error {
	if h.shots == nil {
		return errNoShots
	}
	reqs, gone, disconnect := h.shots.Connect()
	defer disconnect()
	if err := stream.Send(nil); err != nil {
		return err
	}
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-gone:
			return connect.NewError(connect.CodeAborted, errors.New("another capturer connected"))
		case r := <-reqs:
			if err := stream.Send(r); err != nil {
				return err
			}
		}
	}
}

// PublishShot answers one shot request.
func (h *UI) PublishShot(_ context.Context, req *connect.Request[v1.PublishShotRequest]) (*connect.Response[v1.PublishShotResponse], error) {
	if h.shots == nil {
		return nil, errNoShots
	}
	m := req.Msg
	err := h.shots.Publish(m)
	switch {
	case err == nil:
		return connect.NewResponse(&v1.PublishShotResponse{}), nil
	case errors.Is(err, shot.ErrUnknownID):
		return nil, connect.NewError(connect.CodeNotFound, err)
	case errors.Is(err, shot.ErrTooLarge):
		return nil, connect.NewError(connect.CodeResourceExhausted, err)
	}
	return nil, connect.NewError(connect.CodeInvalidArgument, err)
}
