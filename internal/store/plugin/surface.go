package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// Surface instances. One instance is one surface for one scope:
// <plugin>/<surface>/<scope id>. The first watcher opens it in the plugin
// (surface/open), watchers going from none to some and back flip surface/visibility, and
// the last one leaving starts a grace after which it is closed (surface/close, reason
// idle). An open instance whose thread or project goes away is closed at once
// (context-gone), and one whose when clause stops holding too (unavailable; it reopens
// for its watchers when the clause holds again): see recheck. The instance keeps its
// last view, so a returning watcher paints at once. Views do not go on the bus: each
// watcher pulls the instance's latest state, coalesced.

// Defaults for the surface Options.
const (
	// DefaultSurfaceGrace is long enough that a plugin's per-instance state (the selected
	// run, a tab) survives switching to another thread and back.
	DefaultSurfaceGrace = 10 * time.Minute
	// DefaultPageGrace is as long as a window is kept after its events stream ended
	// (api.WindowGrace): a window that lost the daemon for a moment watches its page again, and
	// the page goes on with the question that its user has open.
	DefaultPageGrace        = 10 * time.Second
	DefaultFirstViewTimeout = 10 * time.Second
	DefaultCoalesce         = 100 * time.Millisecond
	DefaultActTimeout       = 10 * time.Second
	DefaultFloodQuiet       = time.Minute
	// DefaultCallTime is how long a page's call may take (Options.CallTime).
	DefaultCallTime = pageapi.CallTime
)

const (
	surfaceOpenTimeout = 5 * time.Second
	// A plugin sending more than floodRate views a second for floodSeconds seconds is
	// throttled to one a second, until Options.FloodQuiet has passed without such a
	// second.
	floodRate         = 50
	floodSeconds      = 10
	throttledInterval = time.Second
	// maxRawPage bounds view/update's page before decoding (Page.Validate has the limit).
	maxRawPage          = 1 << 20
	toastRing           = 16
	maxClosed           = 64
	maxToastText        = 200
	maxToastDescription = 500
)

// SurfacePhase is an instance's host-side state.
type SurfacePhase int

const (
	// PhaseOpening: surface/open sent, no view from this run yet.
	PhaseOpening SurfacePhase = iota + 1
	// PhaseLive: the plugin has sent a page.
	PhaseLive
	// PhaseNotResponding: no view in time after opening, or no answer to surface/open.
	PhaseNotResponding
	// PhasePluginDown: the plugin is not running.
	PhasePluginDown
	// PhaseFailed: the plugin refused to open it, or its first page was not valid.
	PhaseFailed
)

func (p SurfacePhase) String() string {
	switch p {
	case PhaseOpening:
		return "opening"
	case PhaseLive:
		return "live"
	case PhaseNotResponding:
		return "not responding"
	case PhasePluginDown:
		return "plugin down"
	case PhaseFailed:
		return "failed"
	}
	return fmt.Sprintf("SurfacePhase(%d)", int(p))
}

// SurfaceRef names an instance by plugin, surface and the caller's context, or by the
// key of an instance the store already has.
type SurfaceRef struct {
	// Headless is a one-shot GetSurface, never a mounted document.
	Headless        bool
	Plugin, Surface string
	Target          string // optional tab scope, validated again when the tab is restored
	Context         command.Context
	Instance        string
	// Tab is the layout tab that the window opens it for, which only the window says: a File
	// tab's file that the user showed there opens in it (FileGrants).
	Tab string
	// Window is a call of the window's own credential, which alone has tabs (reopen).
	Window bool
}

// SurfaceState is an instance's state.
type SurfaceState struct {
	Instance    string
	Phase       SurfacePhase
	Message     string
	PluginState State
	// PageErrors is what the page that the app shows now did not catch.
	PageErrors []PageError
}

// SurfaceView is one version of an instance's view: what its page may know and do. JSON is
// a pluginsdk.Page, validated and encoded by the daemon.
type SurfaceView struct {
	Instance      string
	Version       uint64
	JSON          []byte
	Frontend      *FrontendPage
	PageAssets    *PageAssets
	PreferencesID string
	// Reads and Commands are the operations that the page may run, sent with Frontend and
	// PageAssets.
	Reads, Commands []string
}

// SurfaceToast is a toast for an instance's viewers.
type SurfaceToast struct {
	Instance, Text string
	Level          pluginsdk.ToastLevel
	// Description is optional detail under the text (the title).
	Description string
}

// SurfaceUpdate is one item of a watcher's stream: exactly one field is set.
type SurfaceUpdate struct {
	State *SurfaceState
	View  *SurfaceView
	Toast *SurfaceToast
	// Err ends the stream: the watch went on to its instance again, which refused it, as a view
	// of a File tab is once its file is not shown there (ErrNotShown).
	Err error
}

// ActRequest is one of the actions of an instance's page.
type ActRequest struct {
	// Instance is the instance key; when empty, Ref names it.
	Instance string
	Ref      SurfaceRef
	// Version acted on; 0 is the current one.
	Version uint64
	// Action is the name of one of the page's actions (pluginsdk.PageAction).
	Action string
	// Context is what the acting panel shows (the plugin's SurfaceAct.Context); when it
	// is empty and Ref names the instance, Ref's context.
	Context command.Context
	// Window is a call of the window's own credential, which alone has tabs (reopen).
	Window bool
}

// Surfaces is the surface half of the plugin store. *Manager implements it.
type Surfaces interface {
	// SurfaceAvailable reports whether a surface is available in uctx, why not, and
	// whether that is only for now (its when clause waits on a fact not known yet).
	SurfaceAvailable(plugin, surface string, uctx command.Context) Availability
	// OpenPluginTab validates a deep link and finds or creates a tab.
	OpenPluginTab(context.Context, SurfaceRef, Placement) (ShowResult, error)
	// WatchSurface opens (or joins) the instance ref names and streams its updates until
	// ctx ends; it returns the instance key. The channel closes when ctx ends.
	WatchSurface(ctx context.Context, ref SurfaceRef) (string, <-chan SurfaceUpdate, error)
	// Attachable reports, as nil or why not, whether a caller may attach to the instance by its
	// key, as it could open it (reopen): before the window draws a shot of it for another.
	Attachable(instance string, window bool) error
	// WatchFrontendResources is what a page watches, all of it, and ChangePageWatches says what
	// that is.
	WatchFrontendResources(ctx context.Context, req FrontendCall, session string) (*PageWatches, error)
	ChangePageWatches(session string, start []PageWatch, end []uint64) error
	// SettlePageWatches returns when they show what has changed from began until now.
	SettlePageWatches(ctx context.Context, session string, began time.Time, action string) (number uint64, err error)
	// RequestPageBackend sends one declared request to the page's own executable.
	RequestPageBackend(ctx context.Context, binding string, req pluginsdk.SurfaceRequest) (json.RawMessage, error)
	// CallFrontend runs one read or action for a mounted page.
	CallFrontend(ctx context.Context, req FrontendCall) (FrontendResult, error)
	// MountedPage is the page that req names while it is mounted: open ends with the page.
	MountedPage(req FrontendCall) (open context.Context, err error)
	// PrefetchData reads ahead for the next page that reads the same.
	PrefetchData(ctx context.Context, c DataCall) error
	// PackageAhead is the package part of the surface's page, for a document loaded before its tab.
	PackageAhead(plugin, surface string) (*FrontendPage, error)
	// PageCredential looks up metadata or saves a native editor submission.
	PageCredential(ctx context.Context, req PageCredentialRequest) (PageCredentialInfo, error)
	// PagePlugin names the plugin of a page a window shows now, from the shell's binding.
	PagePlugin(instance, binding string) (string, error)
	// PagePreferences reads the bound page's saved JSON, or replaces it when state is set.
	PagePreferences(instance, id string, state *string) (string, error)
	// SharedPreferences reads the JSON object that all pages of the bound page's surface
	// share, or with patch replaces the members it names (null removes one).
	SharedPreferences(instance, id string, patch *string) (string, error)
	// ReportPageErrors takes what the app saw go wrong in the document it shows.
	ReportPageErrors(instance, binding string, version uint64, errs []PageError) error
	// LogPageShot logs why a page could not be drawn for a screenshot.
	LogPageShot(plugin, surface, why string)
	// Act forwards an action to the plugin (surface/act) and returns the version acted
	// on. A plugin's error wraps ErrPluginRefused.
	Act(ctx context.Context, req ActRequest) (uint64, error)
	// DevSettle, for a watched dev plugin, scans its folder now and waits for the build
	// and restart of any change; it fails when that build failed (devwatch.go). Others
	// return at once.
	DevSettle(ctx context.Context, plugin string) error
}

var _ Surfaces = (*Manager)(nil)

// ErrPluginRefused wraps the error a plugin answered an action with.
var ErrPluginRefused = errors.New("plugin refused")

// surfaceHub holds every instance.
type surfaceHub struct {
	m *Manager

	mu   sync.Mutex
	inst map[string]*instance

	issueMu sync.Mutex
	issues  map[string]map[string]string // plugin → surface → issue

	toastMu sync.Mutex
	toasts  map[string]*rateLimiter

	// recheckTimer runs recheck once after a burst of context changes.
	recheckMu    sync.Mutex
	recheckTimer *time.Timer

	// settling, set only by tests, runs before pluginChanged brings an instance in line.
	settling func()

	stop chan struct{}
	done chan struct{}
}

func newSurfaceHub(m *Manager) *surfaceHub {
	return &surfaceHub{m: m, inst: map[string]*instance{}, issues: map[string]map[string]string{},
		toasts: map[string]*rateLimiter{}, stop: make(chan struct{}), done: make(chan struct{})}
}

// run follows plugin state changes: a plugin that starts (again) reopens the instances
// someone watches; one that stops leaves them showing that.
func (h *surfaceHub) run(sub *bus.Subscription[Event]) {
	defer close(h.done)
	defer sub.Close()
	for {
		select {
		case <-h.stop:
			return
		case ev, ok := <-sub.C():
			if !ok {
				return
			}
			if sub.Missed() {
				for _, name := range h.plugins() {
					h.pluginChanged(name)
				}
				h.recheckSoon()
				continue
			}
			switch e := ev.(type) {
			case Changed:
				h.pluginChanged(e.Plugin.Name)
			case Removed:
				h.pluginChanged(e.Name)
			case AvailabilityChanged:
				h.recheckSoon()
			}
		}
	}
}

func (h *surfaceHub) close() {
	select {
	case <-h.stop:
		return
	default:
	}
	close(h.stop)
	<-h.done
	h.recheckMu.Lock()
	if h.recheckTimer != nil {
		h.recheckTimer.Stop()
	}
	h.recheckMu.Unlock()
	h.mu.Lock()
	all := make([]*instance, 0, len(h.inst))
	for _, in := range h.inst {
		all = append(all, in)
	}
	h.mu.Unlock()
	for _, in := range all {
		in.mu.Lock()
		in.stopTimersLocked()
		in.closePageLocked()
		in.stopTimer(&in.flood)
		in.mu.Unlock()
	}
}

// plugins names the plugins with instances, also ones that were removed since.
func (h *surfaceHub) plugins() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	names := map[string]bool{}
	for _, in := range h.inst {
		names[in.plugin] = true
	}
	return slices.Collect(maps.Keys(names))
}

func (h *surfaceHub) instancesOf(plugin string) []*instance {
	h.mu.Lock()
	defer h.mu.Unlock()
	var out []*instance
	for _, in := range h.inst {
		if in.plugin == plugin {
			out = append(out, in)
		}
	}
	return out
}

// pluginChanged brings the plugin's instances in line with whether it runs. It reads that
// under the instance's lock: an answer from before the lock can be older than the page the
// instance has opened since, which was then closed and opened again at another version.
func (h *surfaceHub) pluginChanged(name string) {
	for _, in := range h.instancesOf(name) {
		if h.settling != nil {
			h.settling()
		}
		in.mu.Lock()
		conn, frontend := h.m.conn(name), h.m.frontend(name)
		state, why := h.m.whyDown(name)
		reopen := false
		if in.frontend != nil && in.frontend.owner != frontend {
			in.closePageLocked()
		}
		switch {
		case frontend != nil:
			reopen = len(in.watchers) > 0 && in.frontend == nil && in.closedFor == ""
		case conn == nil:
			in.openConn = nil
			in.closePageLocked()
			in.endOpeningLocked()
			in.stopTimer(&in.firstView)
			if len(in.watchers) > 0 && (in.state.Phase != PhasePluginDown || in.state.Message != why) {
				in.setStateLocked(PhasePluginDown, why, state)
			}
		case len(in.watchers) > 0 && in.openConn != conn && in.openingConn != conn && in.closedFor == "":
			// (One the host closed while watched reopens through recheck or a new watcher.)
			reopen = true
		}
		in.mu.Unlock()
		if reopen {
			h.activate(in)
		}
	}
}

// whyDown is the plugin's state and, when it is not running, why in words.
func (m *Manager) whyDown(name string) (State, string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e := m.entries[name]
	if e == nil {
		return StateDisabled, "plugin " + name + " is not installed"
	}
	if e.state == StateRunning {
		return e.state, ""
	}
	return e.state, m.whyDownLocked(e)
}

// instance is one surface instance. Fields after mu are guarded by it.
type instance struct {
	h                      *surfaceHub
	key, plugin, surfaceID string
	// scope is the instance's scope id ("thread:<id>", "project:<id>", …).
	scope string

	mu sync.Mutex // guards the fields below
	// uctx is the context the instance was last opened or acted in: recheck evaluates
	// the when clause in it. pctx is the same context as surface/open sends it. target is the
	// one it was last opened with, if any (target.go).
	uctx         command.Context
	target       string
	pctx         pluginsdk.UiContext
	gallery      *pageGallery // a gallery target's, which its scope id says all of (gallery_target.go)
	facts        map[string]json.RawMessage
	watchers     map[*watcher]struct{}
	frontend     *FrontendPage // nil for a plugin with a backend
	open         *openPage     // nil while nobody may act for the page
	headlessOnly bool          // no mounted document in this group of watchers
	assets       *PageAssets
	page         pageBinding
	// pageErrors are of the document the app shows (ReportPageErrors), and pageErrorLines
	// counts those that were logged.
	pageErrors     []PageError
	pageErrorLines int
	openConn       *hostkit.Conn // surface/open answered on it
	opened         chan struct{} // closed when the surface/open in flight ends (endOpeningLocked)
	openingConn    *hostkit.Conn // surface/open in flight on it
	openVersion    uint64        // version when the last open was sent
	grace          *time.Timer
	pageGrace      *time.Timer // closes the page that nobody watches (closePageLaterLocked)
	firstView      *time.Timer
	closedAt       time.Time // zero while open or watched
	// closedFor is why the host closed it last ("" while open, or never closed).
	closedFor pluginsdk.CloseReason

	version  uint64
	view     *pluginsdk.Page // nil until the first one
	viewJSON []byte          // view, encoded
	state    SurfaceState
	stateSeq uint64
	toastSeq uint64
	toasts   []toastRec

	winStart  time.Time
	winCount  int
	floodWins int
	lastFlood time.Time
	throttled bool
	// flood lifts the throttle a quiet FloodQuiet after the last flooding second
	// (liftFloodLocked).
	flood *time.Timer
}

type toastRec struct {
	seq   uint64
	toast SurfaceToast
}

// watcher is one WatchSurface stream's cursor.
type watcher struct {
	headless bool
	// tab is the layout tab that the window watches for (SurfaceRef.Tab), and unwatch ends what
	// FileGrants.Watch began for a File tab's.
	tab      string
	unwatch  func()
	assets   *PageAssets
	wake     chan struct{}
	version  uint64
	stateSeq uint64
	toastSeq uint64
	leave    chan struct{} // closed (once: left) when the instance is no longer what was asked for
	left     bool
}

func (in *instance) wakeLocked() {
	for w := range in.watchers {
		select {
		case w.wake <- struct{}{}:
		default:
		}
	}
}

func (in *instance) setStateLocked(p SurfacePhase, msg string, ps State) {
	in.state = SurfaceState{Instance: in.key, Phase: p, Message: msg, PluginState: ps}
	in.stateSeq++
	in.wakeLocked()
}

func (in *instance) stopTimer(t **time.Timer) {
	if *t != nil {
		(*t).Stop()
		*t = nil
	}
}

func (in *instance) stopTimersLocked() {
	in.stopTimer(&in.grace)
	in.stopTimer(&in.pageGrace)
	in.stopTimer(&in.firstView)
}

// interval is how often a watcher is sent views.
func (in *instance) interval() time.Duration {
	in.mu.Lock()
	defer in.mu.Unlock()
	if in.throttled {
		return throttledInterval
	}
	return in.h.m.opts.CoalesceInterval
}

// InstanceKey is <plugin>/<surface>/<scope id>.
func InstanceKey(plugin, surface, scope string) string { return plugin + "/" + surface + "/" + scope }

// surfaceSpec finds a surface in the plugin's manifest.
func surfaceSpec(p Plugin, id string) (pluginsdk.SurfaceSpec, bool) {
	i := slices.IndexFunc(p.Manifest.Surfaces, func(s pluginsdk.SurfaceSpec) bool { return s.ID == id })
	if i < 0 {
		return pluginsdk.SurfaceSpec{}, false
	}
	s := p.Manifest.Surfaces[i]
	if s.Scope == "" {
		s.Scope = pluginsdk.ScopeThread
	}
	return s, true
}

// scopeOf is an instance's scope id and the context the plugin is told, for a surface
// in uctx; ok is false (with why) when the context lacks what the scope needs.
func (m *Manager) scopeOf(spec pluginsdk.SurfaceSpec, uctx command.Context) (string, pluginsdk.UiContext, string) {
	env := m.factEnv(uctx)
	switch spec.Scope {
	case pluginsdk.ScopeGlobal:
		return "global", pluginsdk.UiContext{}, ""
	case pluginsdk.ScopeProject:
		if p, ok := env.project(); ok {
			return "project:" + p.ID, pluginsdk.UiContext{ProjectID: p.ID}, ""
		}
		return "", pluginsdk.UiContext{}, "it shows a project: select one (or pass --context-project)"
	case pluginsdk.ScopeWorkspace:
		if w, ok := env.workspace(); ok {
			return "workspace:" + w.ID, pluginsdk.UiContext{WorkspaceID: w.ID}, ""
		}
		return "", pluginsdk.UiContext{}, "it shows a workspace: select one (or pass --context-workspace)"
	case pluginsdk.ScopeWorktree:
		if w := env.worktreePath(); w != "" {
			return "worktree:" + w, pluginsdk.UiContext{ProjectID: env.projectID(), WorktreePath: w}, ""
		}
		return "", pluginsdk.UiContext{}, "it shows a worktree: select one (or pass --context-worktree)"
	case pluginsdk.ScopeItem:
		return "", pluginsdk.UiContext{}, "it needs an item id (pass --item)"
	case pluginsdk.ScopeFile:
		return "", pluginsdk.UiContext{}, "it shows a file: choose it in Settings to draw File tabs (or pass --file)"
	case pluginsdk.ScopePR:
		if pr, ok := env.pullRequest(); ok {
			return fmt.Sprintf("pr:%s#%d", pr.Slug, pr.Number), pluginsdk.UiContext{ProjectID: env.projectID()}, ""
		}
		if _, ok := env.thread(); !ok {
			return "", pluginsdk.UiContext{}, "it shows a thread's pull request: select a thread (or pass --context-thread)"
		}
		return "", pluginsdk.UiContext{}, "the thread has no pull request"
	default:
		if t, ok := env.thread(); ok && t.Archived {
			return "", pluginsdk.UiContext{}, "the thread is archived"
		} else if ok {
			return "thread:" + t.ID, pluginsdk.UiContext{ThreadID: t.ID, ProjectID: env.projectID(), WorktreePath: env.worktreePath(),
				WorkspaceID: env.workspaceID()}, ""
		}
		return "", pluginsdk.UiContext{}, "it shows a thread: select one (or pass --context-thread)"
	}
}

// surfaceAvailability is a surface's availability in uctx: its scope's context, then its
// when clause.
func (m *Manager) surfaceAvailability(spec pluginsdk.SurfaceSpec, uctx command.Context) availability {
	if spec.Scope == "" {
		spec.Scope = pluginsdk.ScopeThread
	}
	if _, _, why := m.scopeOf(spec, uctx); why != "" {
		return availability{reason: why}
	}
	p, err := m.predicate(spec.When)
	if err != nil {
		return availability{reason: "its when clause does not compile: " + err.Error()}
	}
	return m.evalPredicate(p, uctx)
}

// Availability is a surface's availability in a context.
type Availability struct {
	Available bool
	// Unknown: not available for now, because its when clause depends on a pull request's
	// checks that are not known: not fetched yet, not readable, or more than were listed.
	Unknown bool
	// Reason says why it is not available.
	Reason string
}

// SurfaceAvailable implements Surfaces.
func (m *Manager) SurfaceAvailable(plugin, surface string, uctx command.Context) Availability {
	p, ok := m.Snapshot().Plugin(plugin)
	if !ok {
		return Availability{Reason: "plugin " + plugin + " is not installed"}
	}
	spec, ok := surfaceSpec(p, surface)
	if !ok {
		return Availability{Reason: fmt.Sprintf("plugin %s has no surface %q", plugin, surface)}
	}
	if !p.Enabled {
		return Availability{Reason: "plugin " + plugin + " is disabled"}
	}
	a := m.surfaceAvailability(spec, uctx)
	return Availability{Available: a.ok, Unknown: a.unknown, Reason: a.reason}
}

// resolve finds the instance ref names; create makes it when there is none.
func (h *surfaceHub) resolve(ref SurfaceRef, create bool) (*instance, error) {
	if ref.Instance != "" {
		if ref.Target != "" {
			return nil, fmt.Errorf("%w: specify one of instance or target", ErrInvalidArgument)
		}
		if in := h.lookup(ref.Instance); in != nil {
			if err := h.m.reopen(in, ref.Window, ref.Tab); err != nil {
				return nil, err
			}
			return in, nil
		}
		return nil, fmt.Errorf("%w: no surface instance %q (open it by plugin, surface and context first)", ErrNotFound, ref.Instance)
	}
	l, err := h.m.locate(ref)
	if err != nil {
		return nil, err
	}
	scope, pctx, gallery, facts := l.scope, l.model, l.gallery, l.facts
	key := InstanceKey(ref.Plugin, ref.Surface, scope)
	h.mu.Lock()
	defer h.mu.Unlock()
	in := h.inst[key]
	if in == nil && !create {
		return nil, fmt.Errorf("%w: no surface instance %q (watch it first)", ErrNotFound, key)
	}
	if in == nil {
		in = &instance{h: h, key: key, plugin: ref.Plugin, surfaceID: ref.Surface, scope: scope,
			watchers: map[*watcher]struct{}{}}
		in.state, in.stateSeq = SurfaceState{Instance: key, Phase: PhaseOpening}, 1
		h.inst[key] = in
		h.evictLocked()
	}
	in.mu.Lock()
	if len(in.watchers) == 0 && in.pctx != pctx {
		// A retained headless model is valid only for its original context.
		in.closePageLocked()
	}
	in.facts, in.uctx, in.target, in.pctx, in.gallery = facts, ref.Context, ref.Target, pctx, gallery
	in.mu.Unlock()
	return in, nil
}

// reopen checks that a caller may attach to in by its key, as it could open it: in's own target
// and context are opened again, for the caller's tab. Only the window has tabs, so another
// caller is refused an instance that opens only in one, as a File tab's file that pages may not
// read does. A tab that the window does not name is one that shows in now (a watcher of the
// window's), so that a click in the page it shows is checked against the tab it is drawn in.
func (m *Manager) reopen(in *instance, window bool, tab string) error {
	in.mu.Lock()
	ref := SurfaceRef{Plugin: in.plugin, Surface: in.surfaceID, Target: in.target, Context: in.uctx}
	var tabs []string
	switch {
	case !window:
	case tab != "":
		tabs = append(tabs, tab)
	default:
		for w := range in.watchers {
			if w.tab != "" && !w.left {
				tabs = append(tabs, w.tab)
			}
		}
	}
	in.mu.Unlock()
	if len(tabs) == 0 {
		tabs = append(tabs, "")
	}
	var err error
	for _, t := range tabs {
		ref.Tab = t
		if _, err = m.locate(ref); err == nil {
			return nil
		}
	}
	return err
}

// Attachable implements Surfaces.
func (m *Manager) Attachable(key string, window bool) error {
	in := m.surf.lookup(key)
	if in == nil {
		return fmt.Errorf("%w: no surface instance %q (open it by plugin, surface and context first)", ErrNotFound, key)
	}
	return m.reopen(in, window, "")
}

// evictLocked forgets the oldest closed instances beyond maxClosed. h.mu held.
func (h *surfaceHub) evictLocked() {
	var closed []*instance
	for _, in := range h.inst {
		in.mu.Lock()
		if !in.closedAt.IsZero() && len(in.watchers) == 0 {
			closed = append(closed, in)
		}
		in.mu.Unlock()
	}
	if len(closed) <= maxClosed {
		return
	}
	slices.SortFunc(closed, func(a, b *instance) int { return a.closedAt.Compare(b.closedAt) })
	for _, in := range closed[:len(closed)-maxClosed] {
		delete(h.inst, in.key)
		in.mu.Lock()
		in.stopTimer(&in.flood)
		in.mu.Unlock()
	}
}

func (h *surfaceHub) lookup(key string) *instance {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.inst[key]
}

// WatchSurface implements Surfaces.
func (m *Manager) WatchSurface(ctx context.Context, ref SurfaceRef) (string, <-chan SurfaceUpdate, error) {
	if m.isClosed() {
		return "", nil, ErrClosed
	}
	in, w, err := m.surf.attach(ref)
	if err != nil {
		return "", nil, err
	}
	key, out := in.key, make(chan SurfaceUpdate)
	go func() {
		defer close(out)
		for m.surf.serve(ctx, in, w, out) && ref.Instance == "" && !m.isClosed() {
			// The updates name their instance, so one stream can go on with another.
			if in, w, err = m.surf.attach(ref); err != nil {
				select {
				case out <- SurfaceUpdate{Err: err}:
				case <-ctx.Done():
				}
				return
			}
		}
	}()
	return key, out, nil
}

// attach is a new watcher of the instance ref names, opened if it was not.
func (h *surfaceHub) attach(ref SurfaceRef) (*instance, *watcher, error) {
	in, err := h.resolve(ref, true)
	if err != nil {
		return nil, nil, err
	}
	w := &watcher{wake: make(chan struct{}, 1), leave: make(chan struct{}), headless: ref.Headless, tab: ref.Tab}
	if g := h.m.opts.FileGrants; g != nil && ref.Tab != "" && strings.HasPrefix(ref.Target, string(pluginsdk.ScopeFile)+":") {
		w.unwatch = g.Watch(ref.Tab)
	}
	in.mu.Lock()
	in.headlessOnly = ref.Headless && (len(in.watchers) == 0 || in.headlessOnly)
	in.watchers[w] = struct{}{}
	// The first watcher opens it, and so does one of an instance the host closed while
	// it was watched (its when clause had stopped holding).
	activate := len(in.watchers) == 1 || (in.openConn == nil && in.openingConn == nil && in.frontend == nil)
	in.stopTimer(&in.grace)
	in.stopTimer(&in.pageGrace)
	in.closedAt = time.Time{}
	w.toastSeq = in.toastSeq
	in.mu.Unlock()
	if activate {
		h.activate(in)
	}
	select {
	case w.wake <- struct{}{}:
	default:
	}
	return in, w, nil
}

// serve feeds one watcher, at most one batch per interval, until ctx ends (false) or the
// watcher is to go on to another instance (true).
func (h *surfaceHub) serve(ctx context.Context, in *instance, w *watcher, out chan<- SurfaceUpdate) bool {
	defer h.release(in, w)
	for {
		select {
		case <-ctx.Done():
			return false
		case <-w.leave:
			return true
		case <-w.wake:
		}
		for _, u := range in.pull(w) {
			select {
			case out <- u:
			case <-ctx.Done():
				return false
			}
		}
		t := time.NewTimer(in.interval())
		select {
		case <-ctx.Done():
			t.Stop()
			return false
		case <-t.C:
		}
	}
}

// release drops a watcher; the last one hides the instance and starts the grace.
func (h *surfaceHub) release(in *instance, w *watcher) {
	if w.unwatch != nil {
		w.unwatch()
	}
	in.mu.Lock()
	delete(in.watchers, w)
	if !w.headless && !in.shownLocked() {
		in.forgetPageErrorsLocked()
	}
	if len(in.watchers) > 0 {
		in.mu.Unlock()
		return
	}
	conn := in.openConn
	// A CLI inspection and the following act must address the same version
	// even with no window. Retain only a headless descriptor for the same
	// grace as an executable. Mounted pages always release their streams, one
	// whose user has a question of it open after the page grace.
	switch {
	case in.headlessOnly:
	case in.open != nil && in.open.actions.asking():
		in.closePageLaterLocked()
	default:
		in.closePageLocked()
	}
	in.stopTimer(&in.grace)
	in.grace = time.AfterFunc(h.m.opts.SurfaceGrace, func() { h.graceOver(in) })
	in.mu.Unlock()
	if conn != nil {
		_ = conn.Notify(hostkit.MethodSurfaceVisibility, hostkit.SurfaceVisibility{Instance: in.key, Visible: false})
	}
}

// closePageLaterLocked closes the page once the page grace is over and no watcher came back: a
// window that lost the daemon for a moment watches again, and the page goes on with the question
// that its user has open. Callers hold in.mu.
func (in *instance) closePageLaterLocked() {
	in.stopTimer(&in.pageGrace)
	var t *time.Timer
	t = time.AfterFunc(in.h.m.opts.PageGrace, func() {
		in.mu.Lock()
		defer in.mu.Unlock()
		if in.pageGrace != t {
			return
		}
		in.pageGrace = nil
		if len(in.watchers) == 0 {
			in.closePageLocked()
		}
	})
	in.pageGrace = t
}

// graceOver closes an instance nobody came back to.
func (h *surfaceHub) graceOver(in *instance) {
	in.mu.Lock()
	if len(in.watchers) > 0 {
		in.mu.Unlock()
		return
	}
	conn := in.openConn
	in.openConn, in.grace = nil, nil
	in.closePageLocked()
	in.endOpeningLocked()
	in.stopTimer(&in.firstView)
	in.closedAt = h.m.opts.Now()
	in.mu.Unlock()
	if conn != nil {
		_ = conn.Notify(hostkit.MethodSurfaceClose, pluginsdk.SurfaceClose{Instance: in.key, Reason: pluginsdk.CloseIdle})
		h.m.surfLog(in.plugin, "closed %s (no viewer for %s)", in.key, shortDuration(h.m.opts.SurfaceGrace))
	}
	h.mu.Lock()
	h.evictLocked()
	h.mu.Unlock()
}

// activate makes a watched instance visible: open it in the running plugin, or tell
// the plugin it is visible again. It reads whether the plugin runs under the instance's lock,
// as pluginChanged does: an answer from before it can be older than the page another activate
// has opened since (a frontend that started meanwhile), which a "plugin down" would then cover.
func (h *surfaceHub) activate(in *instance) {
	in.mu.Lock()
	if pkg := h.m.frontend(in.plugin); pkg != nil {
		in.mu.Unlock()
		in.openFrontend(pkg)
		return
	}
	conn, session, stop := h.m.run(in.plugin)
	state, why := h.m.whyDown(in.plugin)
	switch {
	case conn == nil:
		in.setStateLocked(PhasePluginDown, why, state)
		in.mu.Unlock()
		return
	case in.openConn == conn:
		in.openPageLocked(session, stop)
		in.mu.Unlock()
		_ = conn.Notify(hostkit.MethodSurfaceVisibility, hostkit.SurfaceVisibility{Instance: in.key, Visible: true})
		return
	case in.openingConn == conn:
		in.openPageLocked(session, stop)
		in.mu.Unlock()
		return
	}
	in.closePageLocked()
	in.endOpeningLocked()
	in.openingConn, in.openConn = conn, nil
	in.opened = make(chan struct{})
	in.openVersion, in.closedFor = in.version, ""
	msg := ""
	if in.view != nil {
		msg = "updating"
	}
	in.setStateLocked(PhaseOpening, msg, StateRunning)
	open := pluginsdk.SurfaceOpen{Instance: in.key, Surface: in.surfaceID, Context: in.pctx, Facts: in.facts}
	in.mu.Unlock()
	go h.open(in, conn, open)
}

// endOpeningLocked ends the surface/open in flight, answered or given up, and lets an act
// that waited on it go on. Callers hold in.mu.
func (in *instance) endOpeningLocked() {
	in.openingConn = nil
	if in.opened != nil {
		close(in.opened)
		in.opened = nil
	}
}

func (h *surfaceHub) open(in *instance, conn *hostkit.Conn, open pluginsdk.SurfaceOpen) {
	ctx, cancel := context.WithTimeout(context.Background(), surfaceOpenTimeout)
	err := conn.Call(ctx, hostkit.MethodSurfaceOpen, open, nil)
	cancel()
	in.mu.Lock()
	if in.openingConn != conn {
		in.mu.Unlock()
		return
	}
	in.endOpeningLocked()
	if err != nil {
		var perr *pluginsdk.Error
		if errors.As(err, &perr) {
			in.setStateLocked(PhaseFailed, perr.Message, StateRunning)
		} else {
			in.setStateLocked(PhaseNotResponding, "did not answer surface/open: "+err.Error(), StateRunning)
		}
		in.mu.Unlock()
		h.m.surfLog(in.plugin, "surface/open %s failed: %v", in.key, err)
		return
	}
	in.openConn = conn
	if in.version == in.openVersion && in.state.Phase == PhaseOpening {
		in.stopTimer(&in.firstView)
		in.firstView = time.AfterFunc(h.m.opts.FirstViewTimeout, func() {
			in.mu.Lock()
			defer in.mu.Unlock()
			in.firstView = nil
			if in.openConn == conn && in.version == in.openVersion && in.state.Phase == PhaseOpening {
				in.setStateLocked(PhaseNotResponding, fmt.Sprintf("no view %s after opening", shortDuration(h.m.opts.FirstViewTimeout)), StateRunning)
			}
		})
	}
	visible := len(in.watchers) > 0
	in.mu.Unlock()
	h.m.surfLog(in.plugin, "opened %s", in.key)
	_ = conn.Notify(hostkit.MethodSurfaceVisibility, hostkit.SurfaceVisibility{Instance: in.key, Visible: visible})
}

// pull is what a watcher has not seen yet: the state, then the view, then toasts.
func (in *instance) pull(w *watcher) []SurfaceUpdate {
	in.mu.Lock()
	defer in.mu.Unlock()
	var out []SurfaceUpdate
	if w.stateSeq != in.stateSeq {
		st := in.state
		st.PageErrors = in.pageErrors
		out = append(out, SurfaceUpdate{State: &st})
		w.stateSeq = in.stateSeq
	}
	if in.version != 0 && (w.version != in.version || w.assets != in.assets) {
		view := &SurfaceView{Instance: in.key, Version: in.version, JSON: in.viewJSON, Frontend: in.frontend, PreferencesID: in.page.id()}
		// Every new watcher gets a self-contained frame. Asset edits wake
		// watchers independently of the backend's model and action version.
		if w.assets != in.assets {
			view.PageAssets, w.assets = in.assets, in.assets
		}
		// A settled inspection uses only the last frame. Retain the entry
		// on every update, without handing the inspector the file map.
		if w.headless && in.assets != nil {
			view.PageAssets = &PageAssets{Entry: in.assets.Entry}
		}
		if view.Frontend != nil || view.PageAssets != nil {
			view.Reads, view.Commands = in.offered()
		}
		out = append(out, SurfaceUpdate{View: view})
		w.version = in.version
	}
	for _, t := range in.toasts {
		if t.seq > w.toastSeq {
			tt := t.toast
			out = append(out, SurfaceUpdate{Toast: &tt})
		}
	}
	w.toastSeq = in.toastSeq
	return out
}

// surfLog writes one of the daemon's lines about a plugin's surfaces into its log.
func (m *Manager) surfLog(plugin, format string, args ...any) {
	if m.isClosed() {
		return // the log files are closed (or closing)
	}
	if e, ok := m.entry(plugin); ok {
		e.logs.add("host", "", fmt.Sprintf(format, args...))
	}
}

// setIssue records (msg != "") or clears a surface's issue and republishes the plugin.
func (h *surfaceHub) setIssue(plugin, surface, msg string) {
	h.issueMu.Lock()
	cur := h.issues[plugin][surface]
	if cur == msg {
		h.issueMu.Unlock()
		return
	}
	if h.issues[plugin] == nil {
		h.issues[plugin] = map[string]string{}
	}
	if msg == "" {
		delete(h.issues[plugin], surface)
	} else {
		h.issues[plugin][surface] = msg
	}
	h.issueMu.Unlock()
	h.m.update(plugin, nil, func(*entry) {})
}

// dropIssues forgets a removed plugin's surface issues: one installed again under its
// name starts without them.
func (h *surfaceHub) dropIssues(plugin string) {
	h.issueMu.Lock()
	defer h.issueMu.Unlock()
	delete(h.issues, plugin)
}

// issuesOf lists a plugin's surface issues, sorted.
func (h *surfaceHub) issuesOf(plugin string) []string {
	h.issueMu.Lock()
	defer h.issueMu.Unlock()
	var out []string
	for s, msg := range h.issues[plugin] {
		out = append(out, "surface "+s+": "+msg)
	}
	slices.Sort(out)
	return out
}

// instanceFor returns the plugin's instance key if the host opened it on conn (or is
// opening it), for view/update.
func (h *surfaceHub) instanceFor(a *actor, key string) (*instance, error) {
	conn := a.running()
	in := h.lookup(key)
	if in == nil || in.plugin != a.name || conn == nil {
		return nil, pluginsdk.NewError(pluginsdk.CodeNotFound, "no open surface instance %q", key)
	}
	in.mu.Lock()
	open := in.openConn == conn || in.openingConn == conn
	in.mu.Unlock()
	if !open {
		return nil, pluginsdk.NewError(pluginsdk.CodeNotFound, "surface instance %q is not open (it was closed, or never opened)", key)
	}
	return in, nil
}

// floodChange is what a view did to an instance's throttle.
type floodChange int

const (
	floodSame floodChange = iota
	floodStarted
	floodEnded
)

// accept installs a valid view and returns its version.
func (in *instance) accept(v *pluginsdk.Page, canon []byte, now time.Time, a *actor) (uint64, floodChange) {
	in.mu.Lock()
	defer in.mu.Unlock()
	flooding := in.countLocked(now)
	page := bindPage(a.pageSession, savedKey(in), v.Key)
	if page == in.page && in.view != nil && bytes.Equal(canon, in.viewJSON) {
		// The same view again: no new version, but the instance is live.
		in.stopTimer(&in.firstView)
		if in.state.Phase != PhaseLive {
			in.setStateLocked(PhaseLive, "", StateRunning)
		}
		in.openPageLocked(a.pageSession, a.stopCh)
		return in.version, flooding
	}
	if page != in.page {
		in.forgetPageErrorsLocked()
		in.closePageLocked()
	}
	in.version++
	in.viewJSON, in.view, in.page = canon, v, page
	// Resolve under the instance lock so a concurrent reload cannot
	// be overwritten by a model referencing the previous snapshot.
	in.assets = a.pageAssets(in.surfaceID)
	in.stopTimer(&in.firstView)
	if in.state.Phase != PhaseLive {
		in.setStateLocked(PhaseLive, "", StateRunning)
	}
	in.openPageLocked(a.pageSession, a.stopCh)
	in.wakeLocked()
	return in.version, flooding
}

// countLocked counts a view for the flood rule and reports when the instance has just
// become throttled or been let go.
func (in *instance) countLocked(now time.Time) floodChange {
	if now.Sub(in.winStart) >= time.Second {
		if in.winCount > floodRate && now.Sub(in.winStart) < 2*time.Second {
			in.floodWins++
			in.lastFlood = now
		} else {
			in.floodWins = 0
		}
		in.winStart, in.winCount = now, 0
	}
	in.winCount++
	switch {
	case !in.throttled && in.floodWins >= floodSeconds:
		in.throttled = true
		return floodStarted
	case in.throttled && now.Sub(in.lastFlood) >= in.floodQuiet():
		in.throttled = false
		in.stopTimer(&in.flood)
		return floodEnded
	}
	return floodSame
}

// floodQuiet is Options.FloodQuiet (DefaultFloodQuiet for an instance without a hub:
// tests).
func (in *instance) floodQuiet() time.Duration {
	if in.h != nil && in.h.m != nil {
		return in.h.m.opts.FloodQuiet
	}
	return DefaultFloodQuiet
}

// liftFloodLocked arms in's flood timer: a quiet FloodQuiet after its last flooding
// second it lifts the throttle and clears the surface's flood issue, for a surface that
// has gone silent (one that sends again is let go as its view arrives, countLocked).
// Callers hold in.mu.
func (h *surfaceHub) liftFloodLocked(in *instance) {
	in.stopTimer(&in.flood)
	if !in.throttled {
		return
	}
	var t *time.Timer
	t = time.AfterFunc(in.lastFlood.Add(h.m.opts.FloodQuiet).Sub(h.m.opts.Now()), func() {
		in.mu.Lock()
		if in.flood != t { // stopped, or armed again since
			in.mu.Unlock()
			return
		}
		in.flood = nil
		if h.m.opts.Now().Sub(in.lastFlood) < h.m.opts.FloodQuiet { // a flooding second since
			h.liftFloodLocked(in)
			in.mu.Unlock()
			return
		}
		in.throttled = false
		in.mu.Unlock()
		h.m.surfLog(in.plugin, "%s is back under %d views a second: showing every view", in.key, floodRate)
		h.setIssue(in.plugin, in.surfaceID+" flood", "")
	})
	in.flood = t
}

// reject records a page that is not valid. A page that is live stays; without one the
// instance says what is wrong in its place.
func (in *instance) reject(displayName, problem string) {
	in.mu.Lock()
	defer in.mu.Unlock()
	if in.state.Phase == PhaseLive {
		return
	}
	in.stopTimer(&in.firstView)
	in.setStateLocked(PhaseFailed, fmt.Sprintf("%s sent a page that Code Foundry cannot show: %s. Its log has more: code-foundry plugin logs %s", displayName, problem, in.plugin), StateRunning)
}

func truncateUTF8(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && n < len(s) && !utf8RuneStart(s[n]) {
		n--
	}
	return s[:n]
}

func utf8RuneStart(b byte) bool { return b&0xC0 != 0x80 }

func (in *instance) toast(t SurfaceToast) {
	in.mu.Lock()
	defer in.mu.Unlock()
	in.toastSeq++
	in.toasts = append(in.toasts, toastRec{seq: in.toastSeq, toast: t})
	if len(in.toasts) > toastRing {
		in.toasts = slices.Delete(in.toasts, 0, len(in.toasts)-toastRing)
	}
	in.wakeLocked()
}
