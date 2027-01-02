package api

import (
	"context"
	"errors"
	"maps"
	"slices"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/capability"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/layout"
)

// Layout implements codefoundryv1connect.LayoutServiceHandler over a layout.Store. The ops
// it runs are converted by the registry in layout_ops.go.
type Layout struct {
	store  layout.Store
	opened func(ctx context.Context, threadID, path string)
	shown  func(st *core.State, rev uint64, tab string)
}

var _ codefoundryv1connect.LayoutServiceHandler = (*Layout)(nil)

// NewLayout returns a LayoutService handler.
func NewLayout(store layout.Store) *Layout { return &Layout{store: store} }

// WithOpened tells f of each file that the user opens from a thread in the app: a path they
// clicked opens no command.
func (h *Layout) WithOpened(f func(ctx context.Context, threadID, path string)) *Layout {
	h.opened = f
	return h
}

// WithShown tells f of each File tab that the window opens for the user, in the layout that has
// it, before the window can hear of it: the user opened its file, and so showed it to the tab's
// view (internal/store/filegrant). Only the window's own credential opens one so, and only with
// the focus: an open without it is one that the window makes for a thread.
func (h *Layout) WithShown(f func(st *core.State, rev uint64, tab string)) *Layout {
	h.shown = f
	return h
}

// Route mounts the service.
func (h *Layout) Route(opts ...connect.HandlerOption) Route {
	path, handler := codefoundryv1connect.NewLayoutServiceHandler(h, opts...)
	return Route{Path: path, Handler: handler}
}

// LayoutMessage is the whole of st's layout as the window models it, which layout.window gives.
func LayoutMessage(st layout.Store) func() *v1.Layout {
	return func() *v1.Layout { return layoutToProto(st.Snapshot()) }
}

// Apply runs one op.
func (h *Layout) Apply(ctx context.Context, req *connect.Request[v1.ApplyLayoutRequest]) (*connect.Response[v1.ApplyLayoutResponse], error) {
	op, err := layoutOpFromProto(req.Msg.GetOp())
	if err != nil {
		return nil, err
	}
	opts := layout.ApplyOptions{ClientID: req.Msg.GetClientId()}
	o, _ := op.(*core.OpenSurface)
	shown := o != nil && o.Tab != nil && o.Tab.Kind == "file" && o.Focus && h.shown != nil && capability.CallerFromContext(ctx).Window
	if shown {
		opts.Committed = func(next *core.State, rev uint64, res core.Result) { h.shown(next, rev, res.Tab) }
	}
	c, err := h.store.Apply(ctx, op, opts)
	if err != nil {
		return nil, layoutError(err)
	}
	if shown && !c.Changed {
		// The tab was open and in front already.
		snap := h.store.Snapshot()
		h.shown(snap.State, snap.Rev, c.Result.Tab)
	}
	if o, ok := op.(*core.OpenSurface); ok && h.opened != nil && o.Tab.Kind == "file" && o.Tab.Thread != "" {
		h.opened(ctx, o.Tab.Thread, o.Tab.Params["path"])
	}
	return connect.NewResponse(applyResponse(c)), nil
}

// applyResponse is what a commit reports to the caller.
func applyResponse(c layout.Commit) *v1.ApplyLayoutResponse {
	r := c.Result
	tabs := func(in []*core.Tab) []*v1.LayoutTab {
		var out []*v1.LayoutTab
		for _, tb := range in {
			out = append(out, layoutTabToProto(tb))
		}
		return out
	}
	return &v1.ApplyLayoutResponse{
		Rev: c.Rev, SpaceId: r.Space, PaneId: r.Pane, TabId: r.Tab, Existing: r.Existing,
		Closed: tabs(r.Closed), Rule: r.Rule, Kept: tabs(r.Kept), Ended: tabs(r.Ended),
		BackTabIds: r.Back, PlacedTabIds: r.Placed, FreshTabIds: r.Fresh, FreshQuickThreadId: r.FreshQuick, SwappedPaneIds: r.Swapped,
		DraftId: r.Draft,
	}
}

// layoutError maps internal/layout's errors (and the store's) to Connect codes.
func layoutError(err error) error {
	code := connect.CodeInternal
	switch {
	case errors.Is(err, core.ErrNotFound):
		code = connect.CodeNotFound
	case errors.Is(err, core.ErrInvalidArgument):
		code = connect.CodeInvalidArgument
	case errors.Is(err, core.ErrAlreadyExists):
		code = connect.CodeAlreadyExists
	case errors.Is(err, core.ErrFailedPrecondition):
		code = connect.CodeFailedPrecondition
	case errors.Is(err, layout.ErrClosed):
		code = connect.CodeUnavailable
	case errors.Is(err, context.Canceled):
		code = connect.CodeCanceled
	case errors.Is(err, context.DeadlineExceeded):
		code = connect.CodeDeadlineExceeded
	}
	if core.IsNoRoom(err) {
		// The reason alone, as the user reads it.
		return connect.NewError(code, errors.New(core.NoRoom))
	}
	return refuse.Connect(code, err)
}

func layoutToProto(snap *layout.Snapshot) *v1.Layout {
	st := snap.State
	out := &v1.Layout{Rev: snap.Rev, CurrentSpaceId: st.CurrentSpace, DefaultSpaceId: st.DefaultSpace, Newer: snap.Newer}
	for _, sp := range st.Spaces {
		out.Spaces = append(out.Spaces, layoutSpaceToProto(sp))
	}
	for _, id := range slices.Sorted(maps.Keys(st.Threads)) {
		out.Threads = append(out.Threads, threadLayoutToProto(id, st.Threads[id]))
	}
	return out
}

func layoutDeltaToProto(d layout.Delta) *v1.LayoutDelta {
	out := &v1.LayoutDelta{
		RemovedSpaceIds:  d.RemovedSpaces,
		SpaceOrder:       d.Order,
		CurrentSpaceId:   d.CurrentSpace,
		DefaultSpaceId:   d.DefaultSpace,
		RemovedThreadIds: d.RemovedThreads,
	}
	for _, sp := range d.Spaces {
		out.Spaces = append(out.Spaces, layoutSpaceToProto(sp))
	}
	for _, e := range d.Threads {
		out.Threads = append(out.Threads, threadLayoutToProto(e.ID, e.State))
	}
	return out
}

func layoutSpaceToProto(sp *core.Space) *v1.LayoutSpace {
	out := &v1.LayoutSpace{Id: sp.ID, Name: sp.Name, Root: layoutNodeToProto(sp.Root), FocusPaneId: sp.Focus, MruTabIds: sp.MRU}
	for _, d := range sp.Drafts {
		out.Drafts = append(out.Drafts, &v1.LayoutDraft{Id: d.ID, Label: d.Label, Params: d.Params})
	}
	return out
}

var layoutDirs = map[core.Dir]v1.LayoutDir{core.Row: v1.LayoutDir_LAYOUT_DIR_ROW, core.Col: v1.LayoutDir_LAYOUT_DIR_COL}

var layoutEdges = map[core.Edge]v1.LayoutEdge{
	core.Left: v1.LayoutEdge_LAYOUT_EDGE_LEFT, core.Right: v1.LayoutEdge_LAYOUT_EDGE_RIGHT,
	core.Top: v1.LayoutEdge_LAYOUT_EDGE_TOP, core.Bottom: v1.LayoutEdge_LAYOUT_EDGE_BOTTOM,
}

func layoutNodeToProto(n *core.Node) *v1.LayoutNode {
	if n == nil {
		return nil
	}
	if n.IsPane() {
		p := &v1.LayoutPane{Id: n.ID, ActiveTabId: n.Active, Collapsed: n.Collapsed}
		for _, tb := range n.Tabs {
			p.Tabs = append(p.Tabs, layoutTabToProto(tb))
		}
		return &v1.LayoutNode{Node: &v1.LayoutNode_Pane{Pane: p}}
	}
	s := &v1.LayoutSplit{Id: n.ID, Dir: layoutDirs[n.Dir], Sizes: n.Sizes}
	for _, k := range n.Kids {
		s.Children = append(s.Children, layoutNodeToProto(k))
	}
	return &v1.LayoutNode{Node: &v1.LayoutNode_Split{Split: s}}
}

func layoutTabToProto(tb *core.Tab) *v1.LayoutTab {
	return &v1.LayoutTab{Id: tb.ID, Kind: tb.Kind, ThreadId: tb.Thread, Key: tb.Key, Params: tb.Params, Title: tb.Title, Name: tb.Name, Preview: tb.Preview, Stays: tb.Stays}
}

func threadLayoutToProto(id string, ts *core.ThreadState) *v1.ThreadLayout {
	out := &v1.ThreadLayout{ThreadId: id, SpaceId: ts.Space, Info: ts.Info}
	if q := ts.Quick; q != nil {
		out.Quick = &v1.QuickTerminal{Open: q.Open, Height: q.Height, Ran: q.Ran}
	}
	if r := ts.Remembered; r != nil {
		out.RememberedPaneId = r.Pane
		for _, rt := range r.Tabs {
			m := &v1.RememberedTab{Tab: layoutTabToProto(rt.Tab), SpaceId: rt.Space, PaneId: rt.Pane, Index: int32(rt.Index), Active: rt.Active, Adjacent: rt.Adjacent}
			if b := rt.Beside; b != nil {
				m.Beside = &v1.LayoutBeside{NeighbourPaneIds: b.Neighbours, Edge: layoutEdges[b.Edge], Frac: b.Frac}
			}
			if f := rt.Fresh; f != nil {
				m.Fresh = &v1.FreshTerminal{Name: f.Name, Ran: f.Ran}
			}
			out.Remembered = append(out.Remembered, m)
		}
	}
	return out
}
