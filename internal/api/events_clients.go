package api

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/presence"
	"github.com/alexwaumann/code-foundry/internal/sidebar"
	"github.com/alexwaumann/code-foundry/internal/store/layout"
)

// Clients is the registry of GUI clients holding an EventService.Watch stream, with
// whether each one's window is visible and focused. It is the one writer of the
// daemon's presence (internal/presence): its Kind paces the GitHub poll and its
// Attended decides whether an open thread view counts as the user seeing the thread.
// Nothing about it is stored. CLI and unspecified clients are not counted.
type Clients struct {
	mu      sync.Mutex
	byID    map[string]*guiClient
	anon    map[*guiClient]bool // GUI streams without a client_id
	tracker *presence.Tracker
	// watchers are told after every change (OnChange).
	watchers []*func()
	// focused counts the times a window was focused, for Front.
	focused uint64
	// kept are the windows whose last stream ended less than grace ago, each with the timer that
	// forgets it (Kept).
	kept  map[string]*time.Timer
	grace time.Duration
}

// WindowGrace is how long a window whose stream ended still counts for what it shows for the
// daemon (Kept). A window keeps its id for as long as its page lives, so one that lost the daemon
// for a moment, as when the Mac slept, comes back under it with its questions still up.
const WindowGrace = 10 * time.Second

type guiClient struct {
	state presence.Client
	// focusedAt is Clients.focused when its window last became focused.
	focusedAt uint64
}

// NewClients returns an empty registry that writes tracker (a fresh one when nil).
// The tracker's subscribers are called after each change with the registry locked, so
// changes arrive in order: they must not call back into the registry.
func NewClients(tracker *presence.Tracker) *Clients {
	if tracker == nil {
		tracker = presence.New()
	}
	return &Clients{byID: map[string]*guiClient{}, anon: map[*guiClient]bool{}, tracker: tracker, kept: map[string]*time.Timer{}, grace: WindowGrace}
}

// WithGrace sets how long a window that left is kept (WindowGrace), for a test.
func (c *Clients) WithGrace(d time.Duration) *Clients {
	c.grace = d
	return c
}

// Tracker is the presence this registry writes.
func (c *Clients) Tracker() *presence.Tracker { return c.tracker }

// Presence is the state the registry's clients make (presence.Of).
func (c *Clients) Presence() presence.State {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.presenceLocked()
}

// Windows is the number of GUI streams joined now: one per open window (app.status).
func (c *Clients) Windows() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.byID) + len(c.anon)
}

// Visible reports whether the GUI client with that id holds a stream and reports its window
// visible. The layout store prefers a visible window's pane area (layout.Viewports).
func (c *Clients) Visible(id string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	g := c.byID[id]
	return id != "" && g != nil && g.state.Visible
}

// Front is the ids of the windows with a stream, the one the user is at first: the focused
// visible one, then the visible ones, then the rest, each by when it was last focused
// (sidebar.Orders: thread.next goes in the window in front).
func (c *Clients) Front() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.frontLocked()
}

func (c *Clients) frontLocked() []string {
	ids := slices.Collect(maps.Keys(c.byID))
	rank := func(g *guiClient) int {
		switch {
		case g.state.Visible && g.state.Focused:
			return 2
		case g.state.Visible:
			return 1
		}
		return 0
	}
	slices.SortFunc(ids, func(a, b string) int {
		ga, gb := c.byID[a], c.byID[b]
		if d := cmp.Compare(rank(gb), rank(ga)); d != 0 {
			return d
		}
		if d := cmp.Compare(gb.focusedAt, ga.focusedAt); d != 0 {
			return d
		}
		return strings.Compare(a, b)
	})
	return ids
}

// Kept is Front, then the windows whose stream ended less than WindowGrace ago: those may come
// back under the same id. What a window shows for the daemon, a question or a dialog, lasts while
// its window is kept, and the change at the end of the grace tells OnChange.
func (c *Clients) Kept() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append(c.frontLocked(), slices.Sorted(maps.Keys(c.kept))...)
}

func (c *Clients) presenceLocked() presence.State {
	all := make([]presence.Client, 0, len(c.byID)+len(c.anon))
	for _, g := range c.byID {
		all = append(all, g.state)
	}
	for g := range c.anon {
		all = append(all, g.state)
	}
	return presence.Of(all)
}

// change runs fn with the registry locked and hands the resulting state to the tracker,
// which tells its subscribers when it changed. The watchers hear of it after, unlocked.
func (c *Clients) change(fn func()) {
	c.mu.Lock()
	fn()
	c.tracker.Set(c.presenceLocked())
	watchers := c.watchers
	c.mu.Unlock()
	for _, w := range watchers {
		(*w)()
	}
}

// OnChange calls fn after each change of the windows, also one that leaves the presence as it
// was (a second window), until stop is called. app.status follows them so.
func (c *Clients) OnChange(fn func()) (stop func()) {
	w := &fn
	c.mu.Lock()
	c.watchers = append(c.watchers, w)
	c.mu.Unlock()
	return func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		for i, x := range c.watchers {
			if x == w {
				// A fresh slice: a change running now keeps the list it started with.
				c.watchers = append(c.watchers[:i:i], c.watchers[i+1:]...)
				return
			}
		}
	}
}

// Join registers a GUI stream and returns the function that removes it. The id is the window's,
// the same for each stream it opens: a second stream with the same id replaces the first, as one
// that reconnects may join before the daemon saw the old one end, and the first's leave then
// leaves the second alone. The window is kept for the grace after its last stream left (Kept).
func (c *Clients) Join(id string, state presence.Client) (leave func()) {
	g := &guiClient{state: state}
	c.change(func() {
		if state.Focused {
			c.focused++
			g.focusedAt = c.focused
		}
		if id == "" {
			c.anon[g] = true
			return
		}
		c.byID[id] = g
		if t := c.kept[id]; t != nil {
			t.Stop()
			delete(c.kept, id)
		}
	})
	return func() {
		c.change(func() {
			if id == "" {
				delete(c.anon, g)
			} else if c.byID[id] == g {
				delete(c.byID, id)
				c.keepLocked(id)
			}
		})
	}
}

// keepLocked keeps window id for the grace, after which a change forgets it. Callers hold c.mu.
func (c *Clients) keepLocked(id string) {
	var t *time.Timer
	t = time.AfterFunc(c.grace, func() {
		c.change(func() {
			if c.kept[id] == t {
				delete(c.kept, id)
			}
		})
	})
	c.kept[id] = t
}

// SetState updates a joined client's window state. It reports false when no open
// stream has that id.
func (c *Clients) SetState(id string, state presence.Client) bool {
	ok := false
	c.change(func() {
		if g := c.byID[id]; g != nil && id != "" {
			if state.Focused && !g.state.Focused {
				c.focused++
				g.focusedAt = c.focused
			}
			g.state, ok = state, true
		}
	})
	return ok
}

// joinClient registers the stream's client when it is a GUI; the returned function
// removes it again. An agent's stream never is one, whatever it says: an open window decides
// what a thread may show, and one that the user looks at that the user saw something.
func (h *Events) joinClient(ctx context.Context, req *v1.WatchEventsRequest) func() {
	if h.deps.Clients == nil || req.GetClientKind() != v1.ClientKind_CLIENT_KIND_GUI || capability.CallerFromContext(ctx).Agent {
		return func() {}
	}
	return h.deps.Clients.Join(req.GetClientId(), presence.Client{Visible: req.GetVisible(), Focused: req.GetFocused()})
}

// SetClientState implements codefoundryv1connect.EventServiceHandler: each part of what a window
// says of itself that is set, in the order of the fields, up to the first refused.
func (h *Events) SetClientState(ctx context.Context, req *connect.Request[v1.SetClientStateRequest]) (*connect.Response[v1.SetClientStateResponse], error) {
	m := req.Msg
	id := m.GetClientId()
	if id == "" && (m.Visible != nil || m.Focused != nil || m.GetSidebarOrder() != nil) {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("client_id is required"))
	}
	if m.Visible != nil || m.Focused != nil {
		if m.Visible == nil || m.Focused == nil {
			return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("visible and focused go together"))
		}
		if h.deps.Clients == nil || !h.deps.Clients.SetState(id, presence.Client{Visible: m.GetVisible(), Focused: m.GetFocused()}) {
			return nil, errNoClient
		}
	}
	if vp := m.GetViewport(); vp != nil {
		if h.deps.Layout == nil {
			return nil, connect.NewError(connect.CodeUnimplemented, errors.New("this daemon keeps no layout"))
		}
		// Kept before the stream opens too, with no client id yet, as the window reports its size
		// as it starts.
		if err := h.deps.Layout.SetViewport(id, layout.Viewport{Width: vp.GetWidth(), Height: vp.GetHeight()}); err != nil {
			return nil, layoutError(err)
		}
	}
	if o := m.GetSidebarOrder(); o != nil {
		// A page, a plugin or a thread has no sidebar to report, and the ids in it are of threads
		// that they may not be shown.
		if !capability.CallerFromContext(ctx).Window {
			return nil, connect.NewError(connect.CodePermissionDenied, errors.New("only the app's window reports its sidebar"))
		}
		if h.deps.Sidebar == nil {
			return nil, connect.NewError(connect.CodeUnimplemented, errors.New("this daemon keeps no sidebar order"))
		}
		err := h.deps.Sidebar.Publish(id, sidebar.Report{
			List: o.GetList(), Folded: o.GetFolded(), Waiting: o.GetWaiting(), Ember: o.GetEmber(), Done: o.GetDone(),
			Popup: o.GetPopup(), PopupSeq: o.GetPopupSeq(),
		})
		if errors.Is(err, sidebar.ErrUnknownWindow) {
			return nil, connect.NewError(connect.CodeNotFound, err)
		}
		if err != nil {
			return nil, fmt.Errorf("sidebar order: %w", err)
		}
	}
	return connect.NewResponse(&v1.SetClientStateResponse{}), nil
}

// errNoClient answers a report for a window whose stream is not open.
var errNoClient = connect.NewError(connect.CodeNotFound, errors.New("no open Watch stream has this client_id"))
