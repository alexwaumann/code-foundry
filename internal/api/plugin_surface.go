package api

import (
	"context"
	"errors"
	"math"
	"strings"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// WithSurfaces serves a plugin's view on PageService.Open, GetSurface and Act from s (the plugin
// store) and fills List's surface availability.
func (h *Plugin) WithSurfaces(s plugin.Surfaces) *Plugin {
	h.surfaces = s
	return h
}

func (h *Plugin) fillAvailability(ps []*v1.Plugin, uctx command.Context) {
	for _, p := range ps {
		for _, s := range p.GetSurfaces() {
			if h.surfaces == nil || !p.GetEnabled() {
				s.UnavailableReason = "plugin " + p.GetName() + " is disabled"
				continue
			}
			a := h.surfaces.SurfaceAvailable(p.GetName(), s.GetId(), uctx)
			s.Available, s.Unknown, s.UnavailableReason = a.Available, a.Unknown, a.Reason
		}
	}
}

func surfaceRefFromProto(r *v1.SurfaceRef) plugin.SurfaceRef {
	return plugin.SurfaceRef{Plugin: r.GetPlugin(), Surface: r.GetSurface(), Context: contextFromProto(r.GetContext()), Instance: r.GetInstance(), Target: r.GetTarget()}
}

// windowTab is the layout tab that the window says a page is in, heard only with its own
// credential: a file that the user showed in a tab is that tab's view's alone (plugin.FileGrants).
func windowTab(ctx context.Context, tab string) string {
	if !capability.CallerFromContext(ctx).Window {
		return ""
	}
	return tab
}

// notShown is ce with the FileNotShown detail when err refuses a view of a File tab whose file
// the user has not shown there, and the window then draws its Show button; with the
// FileNeverShown detail when the user may not show it, and the window says that it does not.
func notShown(err error, ce error) error {
	var out *connect.Error
	if !errors.As(ce, &out) {
		return ce
	}
	var detail proto.Message
	switch {
	case errors.Is(err, plugin.ErrNotShown):
		detail = &v1.FileNotShown{}
	case errors.Is(err, plugin.ErrNeverShown):
		detail = &v1.FileNeverShown{}
	default:
		return ce
	}
	if d, derr := connect.NewErrorDetail(detail); derr == nil {
		out.AddDetail(d)
	}
	return out
}

var surfacePhases = map[plugin.SurfacePhase]v1.SurfacePhase{
	plugin.PhaseOpening:       v1.SurfacePhase_SURFACE_PHASE_OPENING,
	plugin.PhaseLive:          v1.SurfacePhase_SURFACE_PHASE_LIVE,
	plugin.PhaseNotResponding: v1.SurfacePhase_SURFACE_PHASE_NOT_RESPONDING,
	plugin.PhasePluginDown:    v1.SurfacePhase_SURFACE_PHASE_PLUGIN_DOWN,
	plugin.PhaseFailed:        v1.SurfacePhase_SURFACE_PHASE_FAILED,
}

func surfaceStateToProto(s *plugin.SurfaceState) *v1.SurfaceState {
	out := &v1.SurfaceState{Instance: s.Instance, Phase: surfacePhases[s.Phase], Message: s.Message, PluginState: pluginStates[s.PluginState]}
	for _, e := range s.PageErrors {
		out.PageErrors = append(out.PageErrors, &v1.PageError{Message: e.Message, Failed: e.Failed, Count: int32(min(e.Count, math.MaxInt32))})
	}
	return out
}

func surfaceViewToProto(v *plugin.SurfaceView) *v1.SurfaceView {
	return &v1.SurfaceView{Instance: v.Instance, Version: v.Version, PageJson: string(v.JSON)}
}

func surfaceUpdateToProto(u plugin.SurfaceUpdate) *v1.SurfaceUpdate {
	switch {
	case u.State != nil:
		return &v1.SurfaceUpdate{Update: &v1.SurfaceUpdate_State{State: surfaceStateToProto(u.State)}}
	case u.View != nil:
		view := surfaceViewToProto(u.View)
		view.Frontend, view.PageAssets = frontendToProto(u.View), pageAssetsToProto(u.View)
		view.PreferencesId = u.View.PreferencesID
		return &v1.SurfaceUpdate{Update: &v1.SurfaceUpdate_View{View: view}}
	case u.Toast != nil:
		return &v1.SurfaceUpdate{Update: &v1.SurfaceUpdate_Toast{Toast: &v1.SurfaceToast{Instance: u.Toast.Instance, Level: string(u.Toast.Level), Text: u.Toast.Text, Description: u.Toast.Description}}}
	}
	return nil
}

func (h *Plugin) needSurfaces() error {
	if h.surfaces == nil {
		return connect.NewError(connect.CodeUnimplemented, errors.New("surfaces are not served here"))
	}
	return nil
}

// openSurface streams one surface instance (PageService.Open).
func (h *Plugin) openSurface(ctx context.Context, r *v1.SurfaceRef, stream *connect.ServerStream[v1.OpenPageResponse]) error {
	if err := h.needSurfaces(); err != nil {
		return err
	}
	window := capability.CallerFromContext(ctx).Window
	if r.GetAhead() {
		if !window {
			return errNotWindow
		}
		return h.sendAhead(r, stream)
	}
	held := ""
	if window {
		held = r.GetHeldPackage()
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel() // releases the watcher if Send fails
	ref := surfaceRefFromProto(r)
	ref.Tab, ref.Window = windowTab(ctx, r.GetTabId()), capability.CallerFromContext(ctx).Window
	_, ch, err := h.surfaces.WatchSurface(ctx, ref)
	if err != nil {
		return notShown(err, pluginError(err))
	}
	// Flush the headers now: the first update may wait on the plugin.
	if err := stream.Send(nil); err != nil {
		return err
	}
	beat := newHeartbeat(h.beat)
	defer beat.Stop()
	// The binding whose preferences this stream last carried: the page takes them as it mounts
	// and never again, so a plugin that publishes many times a second does not pay two reads and
	// the whole state per push. A page mounted from a later view asks Store.
	var sentFor string
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-beat.C():
			beat.Reset()
			if err := stream.Send(&v1.OpenPageResponse{Update: &v1.OpenPageResponse_Heartbeat{Heartbeat: &v1.StreamHeartbeat{}}}); err != nil {
				return err
			}
		case u, ok := <-ch:
			if !ok {
				return nil
			}
			if u.Err != nil {
				return notShown(u.Err, pluginError(u.Err))
			}
			beat.Reset()
			if msg := surfaceUpdateToProto(u); msg != nil {
				// The window holds this package's files (its load ahead, or an earlier page of it).
				if f := msg.GetView().GetFrontend(); f != nil && held != "" && f.GetPackageSession() == held {
					f.Files = nil
				}
				if v := msg.GetView(); window && v.GetPreferencesId() != "" && v.GetPreferencesId() != sentFor {
					sentFor = v.GetPreferencesId()
					h.withPreferences(v)
				}
				if err := stream.Send(&v1.OpenPageResponse{Update: &v1.OpenPageResponse_Plugin{Plugin: msg}}); err != nil {
					return err
				}
			}
		}
	}
}

// withPreferences puts in a view what Store would answer for its binding now
// (SurfaceView.preferences), read as it is sent so that no change since the view was made is
// missed. A read that fails leaves them out: the page asks Store, which says why. The binding's
// id is not empty.
func (h *Plugin) withPreferences(view *v1.SurfaceView) {
	id := view.GetPreferencesId()
	state, err := h.surfaces.PagePreferences(view.GetInstance(), id, nil)
	if err != nil {
		return
	}
	shared, err := h.surfaces.SharedPreferences(view.GetInstance(), id, nil)
	if err != nil {
		return
	}
	view.Preferences = &v1.PagePreferences{StateJson: state, SharedJson: shared}
}

// defaultSurfaceWait is how long GetSurface waits for a view by default.
const defaultSurfaceWait = 10 * time.Second

// getSurfaceSettle is how long GetSurface waits for a new view after the live state when
// it already has the cached one.
const getSurfaceSettle = 200 * time.Millisecond

// maxSurfaceSettle bounds GetSurfaceParams.SettleMS, and the whole settle: a plugin
// sending views without pause does not hold the call longer.
const maxSurfaceSettle = 30 * time.Second

// GetSurface opens an instance, waits for a view, and returns it.
// With SettleMS it then waits until no new view has come for that long.
func (h *Plugin) GetSurface(ctx context.Context, p command.GetSurfaceParams) (*command.GetSurfaceResult, error) {
	return h.getSurface(ctx, p, nil)
}

// The visitor runs while the exact document returned by this watch is still
// live. GetSurface alone releases it before returning to the caller.
func (h *Plugin) getSurface(ctx context.Context, p command.GetSurfaceParams, visit func(*v1.SurfaceState, *plugin.SurfaceView) error) (*command.GetSurfaceResult, error) {
	if err := h.needSurfaces(); err != nil {
		return nil, err
	}
	if err := h.surfaces.DevSettle(ctx, surfacePlugin(p.Ref.GetPlugin(), p.Ref.GetInstance())); err != nil {
		return nil, pluginError(err)
	}
	wait := time.Duration(p.WaitMS) * time.Millisecond
	if wait <= 0 {
		wait = defaultSurfaceWait
	}
	quiet := min(max(time.Duration(p.SettleMS)*time.Millisecond, 0), maxSurfaceSettle)
	wctx, cancel := context.WithCancel(ctx)
	defer cancel()
	ref := surfaceRefFromProto(p.Ref)
	ref.Headless, ref.Window = true, capability.CallerFromContext(ctx).Window
	_, ch, err := h.surfaces.WatchSurface(wctx, ref)
	if err != nil {
		return nil, pluginError(err)
	}
	out := &command.GetSurfaceResult{}
	var view *plugin.SurfaceView
	first := time.NewTimer(wait)
	defer first.Stop()
	// A view that arrives with (after) the live state ends the wait. A cached view
	// followed by "live" and no new view is current too (the plugin re-sent the same
	// view): it ends the wait shortly after.
	var settle <-chan time.Time
	var pending *plugin.SurfaceState // the last state
	open := true
loop:
	for {
		select {
		case u, ok := <-ch:
			if !ok {
				open = false
				break loop
			}
			switch {
			case u.Err != nil:
				// It went on to an instance that refused it: the answer is what it had.
				open = false
				break loop
			case u.State != nil:
				pending = u.State
				out.State = surfaceStateToProto(u.State)
				switch {
				case u.State.Phase == plugin.PhaseFailed:
					break loop
				case surfacePending(u.State):
					settle = nil
				case view != nil, u.State.PluginState == plugin.StateFailed, u.State.PluginState == plugin.StateIncompatible:
					// Of a plugin that does not run there is at most a cached view still to come.
					settle = time.After(getSurfaceSettle)
				}
			case u.View != nil:
				view = u.View
				out.View = surfaceViewToProto(u.View)
				if pending == nil || !surfacePending(pending) {
					break loop
				}
			}
		case <-settle:
			break loop
		case <-first.C:
			break loop
		}
	}
	if open && quiet > 0 && view != nil && out.State.GetPhase() != v1.SurfacePhase_SURFACE_PHASE_FAILED {
		view = h.settleSurface(ch, out, view, quiet)
	}
	var visitErr error
	if visit != nil {
		visitErr = visit(out.State, view)
	}
	cancel()
	for range ch {
		// Drain until the watcher has let go.
	}
	if visitErr != nil {
		return nil, visitErr
	}
	return out, nil
}

// surfacePlugin is the plugin a request names, by name or by an instance key
// (<plugin>/<surface>/<scope>): a watched dev plugin is settled first (DevSettle), so a
// read right after an edit sees the rebuilt plugin.
func surfacePlugin(name, instance string) string {
	if name != "" {
		return name
	}
	p, _, _ := strings.Cut(instance, "/")
	return p
}

// surfacePending: a view in this state is not the current one yet. The instance is
// opening, or its plugin is down only while it stops and starts again (a restart, a dev
// rebuild): the cached view is the old process's.
func surfacePending(s *plugin.SurfaceState) bool {
	return s.Phase == plugin.PhaseOpening ||
		(s.Phase == plugin.PhasePluginDown && (s.PluginState == plugin.StateStarting || s.PluginState == plugin.StateStopping))
}

// settleSurface reads updates until no view has come for quiet (or maxSurfaceSettle has
// passed, or the stream ends) and returns the last view.
func (h *Plugin) settleSurface(ch <-chan plugin.SurfaceUpdate, out *command.GetSurfaceResult, view *plugin.SurfaceView, quiet time.Duration) *plugin.SurfaceView {
	still := time.NewTimer(quiet)
	defer still.Stop()
	limit := time.NewTimer(maxSurfaceSettle)
	defer limit.Stop()
	for {
		select {
		case u, ok := <-ch:
			if !ok {
				return view
			}
			switch {
			case u.State != nil:
				out.State = surfaceStateToProto(u.State)
			case u.View != nil:
				view = u.View
				out.View = surfaceViewToProto(u.View)
				still.Reset(quiet)
			}
		case <-still.C:
			return view
		case <-limit.C:
			return view
		}
	}
}

// Act forwards one of the page's actions to the plugin.
func (h *Plugin) Act(ctx context.Context, req *connect.Request[v1.SurfaceActRequest]) (*connect.Response[v1.SurfaceActResponse], error) {
	if err := h.needSurfaces(); err != nil {
		return nil, err
	}
	m := req.Msg
	inst := m.GetInstance()
	if inst == "" {
		inst = m.GetRef().GetInstance()
	}
	if err := h.surfaces.DevSettle(ctx, surfacePlugin(m.GetRef().GetPlugin(), inst)); err != nil {
		return nil, pluginError(err)
	}
	window := capability.CallerFromContext(ctx).Window
	ar := plugin.ActRequest{Instance: m.GetInstance(), Version: m.GetVersion(), Action: m.GetAction(), Window: window}
	if m.GetContext() != nil {
		ar.Context = contextFromProto(m.GetContext())
	}
	if m.GetInstance() == "" {
		ar.Ref = surfaceRefFromProto(m.GetRef())
		ar.Ref.Window = window
	}
	ver, err := h.surfaces.Act(ctx, ar)
	if err != nil {
		if errors.Is(err, plugin.ErrPluginRefused) {
			return nil, connect.NewError(connect.CodeAborted, err)
		}
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.SurfaceActResponse{Version: ver}), nil
}

// sendAhead sends the package part of the surface's page, for the window to load before its tab
// exists: the surface's entry, the package's files and its session, then the stream ends. It has
// no instance, version, binding, model, reads or context, and opens nothing in the daemon.
func (h *Plugin) sendAhead(r *v1.SurfaceRef, stream *connect.ServerStream[v1.OpenPageResponse]) error {
	p, err := h.surfaces.PackageAhead(r.GetPlugin(), r.GetSurface())
	if err != nil {
		return pluginError(err)
	}
	view := &v1.SurfaceView{Frontend: &v1.FrontendPage{PackageSession: p.PackageSession, Entry: p.Entry, Files: assetsToProto(p.Files)}}
	return stream.Send(&v1.OpenPageResponse{Update: &v1.OpenPageResponse_Plugin{Plugin: &v1.SurfaceUpdate{Update: &v1.SurfaceUpdate_View{View: view}}}})
}
