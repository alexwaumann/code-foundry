package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// The surface tests run the test binary as a plugin with surfaces (surfacePlugin), under
// its own variable so helper_test.go's modes stay as they are.
const surfaceHelperEnv = "CF_PLUGIN_SURFACE_HELPER"

func init() {
	if os.Getenv(surfaceHelperEnv) != "" {
		if err := pluginsdk.Serve(surfacePlugin()); err != nil {
			fmt.Fprintln(os.Stderr, "serve:", err)
			os.Exit(1)
		}
		os.Exit(0)
	}
}

// panel is the test plugin's main surface: a counter, and what it was last told.
type panel struct {
	h    *pluginsdk.Host
	inst string
	mu   sync.Mutex
	n    int
	got  string
}

// said is a page that says text where a test reads it: the SurfaceView's JSON.
func said(text string, actions ...string) pluginsdk.Page {
	p := pluginsdk.Page{Key: "page", Title: "Page", Summary: text}
	for _, a := range actions {
		p.Actions = append(p.Actions, pluginsdk.PageAction{Key: a, Label: a})
	}
	return p
}

func (p *panel) show() error {
	p.mu.Lock()
	page := said(fmt.Sprintf("count %d; got %s", p.n, p.got), "inc", "flood", "fail", "hang", "exit", "companion")
	p.mu.Unlock()
	return p.h.UpdatePage(p.inst, page)
}

func (p *panel) Act(ctx context.Context, act pluginsdk.SurfaceAct) error {
	if act.Context.ThreadID != "" {
		p.h.Log().Info("act", "viewer", act.Context.ThreadID)
	}
	switch act.Action {
	case "companion":
		if _, err := p.h.Companion(ctx, p.inst, "erase", "review"); pluginsdk.ErrorCode(err) != pluginsdk.CodeInvalidParams {
			return fmt.Errorf("unexpected unknown operation result: %v", err)
		}
		if _, err := p.h.Companion(ctx, p.inst+"/other", pluginsdk.CompanionOpen, "review"); pluginsdk.ErrorCode(err) != pluginsdk.CodeNotFound {
			return fmt.Errorf("unexpected foreign instance result: %v", err)
		}
		state, err := p.h.Companion(ctx, p.inst, pluginsdk.CompanionOpen, "review")
		if err != nil {
			return err
		}
		p.mu.Lock()
		p.got = string(state.State)
		p.mu.Unlock()
	case "inc":
		p.mu.Lock()
		p.n++
		p.mu.Unlock()
	case "flood":
		for i := range 100 {
			p.mu.Lock()
			p.n = 1000 + i
			p.mu.Unlock()
			if err := p.show(); err != nil {
				return err
			}
		}
		return nil
	case "fail":
		return errors.New("it broke")
	case "hang": // past the host's act timeout
		select {
		case <-ctx.Done():
		case <-time.After(5 * time.Second):
		}
		return nil
	case "exit": // the plugin stops while it has the act
		os.Exit(3)
	}
	return p.show()
}

func (p *panel) Visibility(v bool) { p.h.Log().Info("visibility", "instance", p.inst, "visible", v) }
func (p *panel) Close(r pluginsdk.CloseReason) {
	p.h.Log().Info("closed", "instance", p.inst, "reason", string(r))
}

// openGate holds every panel open while it is set (the hold-open command) until
// release-open: a test that must see what a watcher gets before the plugin's fresh view
// controls when that view comes.
var openGate struct {
	mu sync.Mutex
	ch chan struct{}
}

type still struct{}

func (still) Act(context.Context, pluginsdk.SurfaceAct) error { return nil }
func (still) Visibility(bool)                                 {}
func (still) Close(pluginsdk.CloseReason)                     {}

func surfacePlugin() pluginsdk.Plugin {
	setCtx := func(v any) pluginsdk.CommandFunc {
		return func(_ context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
			return pluginsdk.CommandResult{Message: "ok"}, h.SetContext(pluginsdk.ContextParams{Key: "on", Value: v, Thread: req.Context.ThreadID})
		}
	}
	return pluginsdk.Plugin{
		OnSecretChanged: func(_ context.Context, h *pluginsdk.Host, c pluginsdk.SecretChanged) {
			h.Log().Info("secret changed", "key", c.Key, "deleted", c.Deleted)
		},
		Commands: map[string]pluginsdk.CommandFunc{
			"on":  setCtx(true),
			"off": setCtx(nil),
			"ask": func(ctx context.Context, h *pluginsdk.Host, _ pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				res, err := h.InvokeAsk(ctx, "thread.archive", nil, pluginsdk.UiContext{ThreadID: "s-1"})
				res.JSON, _ = json.Marshal(res.Asked)
				return res.CommandResult, err
			},
			"toast": func(_ context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				if d := req.Arg("description"); d != "" {
					return pluginsdk.CommandResult{}, h.ToastWith(pluginsdk.ToastParams{Instance: req.Arg("instance"), Level: pluginsdk.ToastSuccess, Text: "Saved", Description: d})
				}
				return pluginsdk.CommandResult{}, h.ToastIn(req.Arg("instance"), pluginsdk.ToastError, "boom")
			},
			"hold-open": func(context.Context, *pluginsdk.Host, pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				openGate.mu.Lock()
				defer openGate.mu.Unlock()
				if openGate.ch == nil {
					openGate.ch = make(chan struct{})
				}
				return pluginsdk.CommandResult{Message: "held"}, nil
			},
			"release-open": func(context.Context, *pluginsdk.Host, pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				openGate.mu.Lock()
				defer openGate.mu.Unlock()
				if openGate.ch != nil {
					close(openGate.ch)
					openGate.ch = nil
				}
				return pluginsdk.CommandResult{Message: "released"}, nil
			},
		},
		Surfaces: map[string]pluginsdk.SurfaceFactory{
			"requests": newRequestSurface,
			"overview": newModelSurface,
			"detail":   newModelSurface,
			"panel": func(ctx context.Context, h *pluginsdk.Host, open pluginsdk.SurfaceOpen) (pluginsdk.Surface, error) {
				openGate.mu.Lock()
				gate := openGate.ch
				openGate.mu.Unlock()
				if gate != nil {
					select {
					case <-gate:
					case <-ctx.Done():
						return nil, ctx.Err()
					}
				}
				p := &panel{h: h, inst: open.Instance}
				h.Log().Info("open", "instance", open.Instance, "thread", open.Context.ThreadID, "project", open.Context.ProjectID, "facts", len(open.Facts))
				return p, p.show()
			},
			"gated": func(_ context.Context, h *pluginsdk.Host, open pluginsdk.SurfaceOpen) (pluginsdk.Surface, error) {
				return still{}, h.UpdatePage(open.Instance, said("gated"))
			},
			"checks": func(_ context.Context, h *pluginsdk.Host, open pluginsdk.SurfaceOpen) (pluginsdk.Surface, error) {
				facts, _ := json.Marshal(map[string]any{"facts": open.Facts, "repo": open.Context.Repo, "number": open.Context.Number})
				return still{}, h.UpdatePage(open.Instance, said(string(facts)))
			},
			"silent": func(context.Context, *pluginsdk.Host, pluginsdk.SurfaceOpen) (pluginsdk.Surface, error) {
				return still{}, nil
			},
			// Shows its view, then takes a while to answer surface/open.
			"slowopen": func(_ context.Context, h *pluginsdk.Host, o pluginsdk.SurfaceOpen) (pluginsdk.Surface, error) {
				p := &panel{h: h, inst: o.Instance}
				if err := p.show(); err != nil {
					return nil, err
				}
				time.Sleep(300 * time.Millisecond)
				return p, nil
			},
		},
	}
}

func surfaceManifest() pluginsdk.Manifest {
	mf := pluginsdk.Manifest{
		Name: "surf", DisplayName: "Surf", Version: "0.1.0", Protocol: pluginsdk.ProtocolVersion, Exec: []string{"bin/plugin"},
		Commands: []pluginsdk.CommandSpec{
			{Name: "on", Title: "On"}, {Name: "off", Title: "Off"}, {Name: "ask", Title: "Ask"},
			{Name: "toast", Title: "Toast", Args: []pluginsdk.ArgSpec{{Name: "instance"}, {Name: "description"}}},
			{Name: "gated-cmd", Title: "Gated", When: "surf.on"},
			{Name: "broken-when", Title: "Broken when", When: "thread &&"},
			{Name: "hold-open", Title: "Hold open"}, {Name: "release-open", Title: "Release open"},
		},
		Surfaces: []pluginsdk.SurfaceSpec{
			{ID: "panel", Title: "Panel"},
			{ID: "gated", Title: "Gated", When: "surf.on"},
			{ID: "checks", Title: "Checks", Scope: pluginsdk.ScopePR, When: `"github-actions" in pr.checks.provider`},
			{ID: "silent", Title: "Silent", Scope: pluginsdk.ScopeGlobal},
			{ID: "proj", Title: "Project", Scope: pluginsdk.ScopeProject},
			{ID: "slowopen", Title: "Slow to open"},
		},
	}
	for i := range mf.Surfaces {
		mf.Surfaces[i].Entry = "ui/index.html"
	}
	return mf
}

// fakeFacts is a FactSource whose pull request checks wait for release.
type fakeFacts struct {
	mu      sync.Mutex
	threads map[string]plugin.ThreadFacts
	checks  []plugin.CheckRun
	// truncated: checks are not all of them.
	truncated bool
	release   chan struct{}
	fetches   int
	// checkouts are the registered checkouts by path, with their project.
	checkouts map[string]string
}

func (f *fakeFacts) Checkout(path string) (string, string, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	in := ""
	for dir := range f.checkouts {
		if strings.HasPrefix(path+"/", dir+"/") && len(dir) > len(in) {
			in = dir
		}
	}
	if in == "" {
		return "", "", ""
	}
	return f.checkouts[in], in, strings.TrimPrefix(strings.TrimPrefix(path, in), "/")
}

func (f *fakeFacts) Thread(id string) (plugin.ThreadFacts, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	t, ok := f.threads[id]
	return t, ok
}

func (f *fakeFacts) Project(id string) (plugin.ProjectFacts, bool) {
	return plugin.ProjectFacts{ID: id, Name: id}, id != ""
}

func (f *fakeFacts) PullRequestChecks(ctx context.Context, _ string, _ int) (plugin.CheckList, error) {
	f.mu.Lock()
	f.fetches++
	rel := f.release
	f.mu.Unlock()
	select {
	case <-rel:
	case <-ctx.Done():
		return plugin.CheckList{}, ctx.Err()
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	return plugin.CheckList{Runs: f.checks, Truncated: f.truncated}, nil
}

type surfEnv struct {
	*env
	facts *fakeFacts
	emit  *commandtest.Emitter
}

// newSurfEnv starts a manager with the surface plugin enabled and running.
func newSurfEnv(t *testing.T, mod func(*plugin.Options)) *surfEnv {
	t.Helper()
	facts := &fakeFacts{release: make(chan struct{}), threads: map[string]plugin.ThreadFacts{
		"s-1": {ID: "s-1", ProjectID: "p-1", PullRequests: []plugin.PullRequestRef{{Slug: "o/r", Number: 1, URL: "https://github.com/o/r/pull/1"}}},
		"s-2": {ID: "s-2", ProjectID: "p-1"},
	}}
	emit := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
	e := newEnv(t, func(o *plugin.Options) {
		o.Facts, o.Emitter = facts, emit
		o.SurfaceGrace, o.FirstViewTimeout, o.CoalesceInterval = 300*time.Millisecond, 500*time.Millisecond, 20*time.Millisecond
		if mod != nil {
			mod(o)
		}
	})
	pkg := filepath.Join(e.opts.Dir, "surf")
	for _, dir := range []string{"bin", "ui"} {
		if err := os.MkdirAll(filepath.Join(pkg, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(pkg, "ui", "index.html"), []byte("<main>page</main>"), 0o644); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(surfaceManifest())
	if err := os.WriteFile(filepath.Join(pkg, "plugin.json"), b, 0o644); err != nil {
		t.Fatal(err)
	}
	script := fmt.Sprintf("#!/bin/sh\n%s=1 exec '%s'\n", surfaceHelperEnv, plugin.HelperBin(t))
	if err := os.WriteFile(filepath.Join(pkg, "bin", "plugin"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	m := e.start()
	if _, err := m.Enable(context.Background(), "surf", true); err != nil {
		t.Fatal(err)
	}
	e.waitState("surf", plugin.StateRunning)
	return &surfEnv{env: e, facts: facts, emit: emit}
}

// watcher collects one WatchSurface stream.
type watcher struct {
	t      *testing.T
	key    string
	ch     <-chan plugin.SurfaceUpdate
	cancel context.CancelFunc
}

func (e *surfEnv) watch(surface string, uctx command.Context) *watcher {
	e.t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	key, ch, err := e.m.WatchSurface(ctx, plugin.SurfaceRef{Plugin: "surf", Surface: surface, Context: uctx})
	if err != nil {
		cancel()
		e.t.Fatalf("watch %s: %v", surface, err)
	}
	e.t.Cleanup(cancel)
	return &watcher{t: e.t, key: key, ch: ch, cancel: cancel}
}

// until reads updates until cond accepts one; it fails after 10 s.
func (w *watcher) until(what string, cond func(u plugin.SurfaceUpdate) bool) plugin.SurfaceUpdate {
	w.t.Helper()
	timeout := time.After(10 * time.Second)
	for {
		select {
		case u, ok := <-w.ch:
			if !ok {
				w.t.Fatalf("%s: stream closed", what)
			}
			if cond(u) {
				return u
			}
		case <-timeout:
			w.t.Fatalf("%s: timed out", what)
		}
	}
}

func (w *watcher) view(what string, cond func(v *plugin.SurfaceView) bool) *plugin.SurfaceView {
	w.t.Helper()
	return w.until(what, func(u plugin.SurfaceUpdate) bool { return u.View != nil && cond(u.View) }).View
}

func (w *watcher) state(what string, p plugin.SurfacePhase) *plugin.SurfaceState {
	w.t.Helper()
	return w.until(what, func(u plugin.SurfaceUpdate) bool { return u.State != nil && u.State.Phase == p }).State
}

func contains(s string) func(v *plugin.SurfaceView) bool {
	return func(v *plugin.SurfaceView) bool { return strings.Contains(string(v.JSON), s) }
}

func (e *surfEnv) act(key string, req plugin.ActRequest) (uint64, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	req.Instance = key
	return e.m.Act(ctx, req)
}

func (e *surfEnv) waitLog(what string) {
	e.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for !strings.Contains(e.logText("surf"), what) {
		if time.Now().After(deadline) {
			e.t.Fatalf("log lacks %q:\n%s", what, e.logText("surf"))
		}
		time.Sleep(10 * time.Millisecond)
	}
}

var s1 = command.Context{ActiveThreadID: "s-1"}

func TestSurfaceLifecycle(t *testing.T) {
	e := newSurfEnv(t, nil)
	w := e.watch("panel", s1)
	if w.key != "surf/panel/thread:s-1" {
		t.Fatalf("key %s", w.key)
	}
	w.state("live", plugin.PhaseLive)
	v1v := w.view("first view", contains("count 0"))
	e.waitLog("log info open facts=0 instance=surf/panel/thread:s-1 project=p-1 thread=s-1")
	e.waitLog("visible=true")

	if _, err := e.act(w.key, plugin.ActRequest{Action: "inc"}); err != nil {
		t.Fatal(err)
	}
	v2 := w.view("after inc", contains("count 1"))
	if v2.Version != v1v.Version+1 {
		t.Errorf("versions %d then %d", v1v.Version, v2.Version)
	}
	// The act carries the acting panel's context (the plugin's SurfaceAct.Context).
	if _, err := e.act(w.key, plugin.ActRequest{Action: "inc", Context: command.Context{ActiveThreadID: "s-viewer"}}); err != nil {
		t.Fatal(err)
	}
	e.waitLog("act viewer=s-viewer")
	w.view("after the second inc", contains("count 2"))
	// A second watcher gets the current view at once.
	w2 := e.watch("panel", s1)
	w2.view("second watcher", contains("count 2"))
	w2.cancel()
	w.cancel()
	e.waitLog("visible=false")
	e.waitLog("host  closed surf/panel/thread:s-1 (no viewer for")
	e.waitLog("log info closed instance=surf/panel/thread:s-1")

	// Back after the grace: the cached view paints, then the plugin reopens it. The plugin
	// holds the open until the test has seen the cached view: a watcher's first update
	// comes from its own goroutine, and a reopen that answered first (a fresh view and
	// the open's answer) left the watcher only the live state and the fresh view.
	if _, err := e.invoke("plugin.surf.hold-open", nil, command.Context{}); err != nil {
		t.Fatal(err)
	}
	w3 := e.watch("panel", s1)
	st := w3.until("first update", func(u plugin.SurfaceUpdate) bool { return u.State != nil }).State
	if st.Phase != plugin.PhaseOpening || st.Message != "updating" {
		t.Errorf("reopen state %+v", st)
	}
	w3.view("cached view", contains("count 2"))
	if _, err := e.invoke("plugin.surf.release-open", nil, command.Context{}); err != nil {
		t.Fatal(err)
	}
	w3.view("fresh view", contains("count 0"))

	// Another thread is another instance; a project-scoped surface needs a project.
	if w4 := e.watch("panel", command.Context{ActiveThreadID: "s-2"}); w4.key != "surf/panel/thread:s-2" {
		t.Errorf("s-2 key %s", w4.key)
	}
	if _, _, err := e.m.WatchSurface(context.Background(), plugin.SurfaceRef{Plugin: "surf", Surface: "panel"}); !errors.Is(err, plugin.ErrFailedPrecondition) ||
		!strings.Contains(err.Error(), "it shows a thread") {
		t.Errorf("no thread: %v", err)
	}
	if _, _, err := e.m.WatchSurface(context.Background(), plugin.SurfaceRef{Plugin: "surf", Surface: "nope", Context: s1}); !errors.Is(err, plugin.ErrNotFound) {
		t.Errorf("unknown surface: %v", err)
	}
	// An act by ref on a context nobody watches makes no instance.
	if _, err := e.m.Act(context.Background(), plugin.ActRequest{Ref: plugin.SurfaceRef{Plugin: "surf", Surface: "proj", Context: command.Context{ActiveThreadID: "s-2"}}, Action: "inc"}); !errors.Is(err, plugin.ErrNotFound) {
		t.Errorf("act on an unwatched instance: %v", err)
	}
	if w5 := e.watch("proj", s1); w5.key != "surf/proj/project:p-1" {
		t.Errorf("project key from the thread: %s", w5.key)
	}
}

func TestSurfaceCompanions(t *testing.T) {
	calls := make(companionSink, 3)
	e := newSurfEnv(t, func(o *plugin.Options) { o.Companions = calls })
	w := e.watch("panel", s1)
	w.view("first", contains("count 0"))
	if _, err := e.act(w.key, plugin.ActRequest{Action: "companion", Context: command.Context{ActiveThreadID: "s-2"}}); err != nil {
		t.Fatal(err)
	}
	w.view("companion", contains("got open"))
	if len(calls) != 1 {
		t.Fatalf("want one granted request, got %d", len(calls))
	}
	if r := <-calls; r.Instance != w.key || r.ThreadID != "s-1" || r.Link == "" || r.Label != "Surf" || r.Op != pluginsdk.CompanionOpen {
		t.Fatalf("wrong instance or viewer supplied the thread: %+v", r)
	}
}

func TestSurfaceActs(t *testing.T) {
	e := newSurfEnv(t, nil)
	w := e.watch("panel", s1)
	first := w.view("first", contains("count 0"))
	tests := []struct {
		name string
		req  plugin.ActRequest
		want error
		msg  string
	}{
		{"no action", plugin.ActRequest{}, plugin.ErrInvalidArgument, "name the action"},
		{"unknown action", plugin.ActRequest{Action: "zz"}, plugin.ErrInvalidArgument, `no action "zz"`},
		{"plugin error", plugin.ActRequest{Action: "fail"}, plugin.ErrPluginRefused, "it broke"},
		{"another version", plugin.ActRequest{Action: "inc", Version: 999}, plugin.ErrFailedPrecondition, "the page changed"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := e.act(w.key, tt.req)
			if !errors.Is(err, tt.want) || !strings.Contains(err.Error(), tt.msg) {
				t.Errorf("err = %v, want %v with %q", err, tt.want, tt.msg)
			}
		})
	}
	if ver, err := e.act(w.key, plugin.ActRequest{Action: "inc", Version: first.Version}); err != nil || ver != first.Version {
		t.Errorf("act on version %d: %d, %v", first.Version, ver, err)
	}
	if _, err := e.m.Act(context.Background(), plugin.ActRequest{Instance: "surf/panel/thread:nope", Action: "inc"}); !errors.Is(err, plugin.ErrNotFound) {
		t.Errorf("unknown instance: %v", err)
	}
}

func TestSurfaceCoalescing(t *testing.T) {
	e := newSurfEnv(t, nil)
	w := e.watch("panel", s1)
	w.view("first", contains("count 0"))
	// 100 pages in a burst reach a watcher coalesced, ending with the last.
	before, _ := e.act(w.key, plugin.ActRequest{Action: "inc"})
	if _, err := e.act(w.key, plugin.ActRequest{Action: "flood"}); err != nil {
		t.Fatal(err)
	}
	seen := 0
	last := w.view("last of the flood", func(v *plugin.SurfaceView) bool {
		seen++
		return strings.Contains(string(v.JSON), "count 1099")
	})
	if last.Version < before+100 || seen > 60 {
		t.Errorf("version %d (from %d), %d views seen", last.Version, before, seen)
	}
}

func TestSurfaceNotRespondingAndPluginDown(t *testing.T) {
	// The restart waits until the page has shown the plugin down: a hub that heard of the crash
	// only after the restart would rightly show the plugin running.
	restart := make(chan time.Time)
	e := newSurfEnv(t, func(o *plugin.Options) {
		o.RestartAfter = func(time.Duration) <-chan time.Time { return restart }
	})
	w := e.watch("silent", command.Context{})
	if w.key != "surf/silent/global" {
		t.Fatalf("key %s", w.key)
	}
	w.state("not responding", plugin.PhaseNotResponding)

	p := e.watch("panel", s1)
	p.view("first", contains("count 0"))
	// Facts set by this run vanish with it.
	if _, err := e.invoke("plugin.surf.on", nil, s1); err != nil {
		t.Fatal(err)
	}
	e.waitAvailable("plugin.surf.show.gated", s1, true)
	pl, _ := e.m.Snapshot().Plugin("surf")
	if err := syscall.Kill(pl.PID, syscall.SIGKILL); err != nil {
		t.Fatal(err)
	}
	st := p.state("plugin down", plugin.PhasePluginDown)
	if st.PluginState != plugin.StateCrashed || !strings.Contains(st.Message, "crashed") {
		t.Errorf("down state %+v", st)
	}
	close(restart)
	p.state("reopened", plugin.PhaseLive)
	// The new process sent the same view (no new version); it acts on it.
	if _, err := e.act(p.key, plugin.ActRequest{Action: "inc"}); err != nil {
		t.Fatal(err)
	}
	p.view("after the restart", contains("count 1"))
	e.waitAvailable("plugin.surf.show.gated", s1, false)
}

// waitAvailable waits for a command's availability in uctx.
func (e *surfEnv) waitAvailable(name string, uctx command.Context, want bool) {
	e.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		c, ok := e.reg.Get(name)
		if ok && c.Available(uctx) == want {
			return
		}
		if time.Now().After(deadline) {
			e.t.Fatalf("%s available = %v, want %v", name, !want, want)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestShowCommandsAndContextFacts(t *testing.T) {
	e := newSurfEnv(t, nil)
	sub := bus.Subscribe[plugin.Event](e.opts.Bus, 256)
	defer sub.Close()
	avail := func(name string, uctx command.Context) bool {
		c, ok := e.reg.Get(name)
		if !ok {
			t.Fatalf("%s not registered", name)
		}
		return c.Available(uctx)
	}
	s2 := command.Context{ActiveThreadID: "s-2"}
	for _, tt := range []struct {
		name string
		uctx command.Context
		want bool
	}{
		{"plugin.surf.show.panel", s1, true},
		{"plugin.surf.show.panel", command.Context{}, false},
		{"plugin.surf.show.panel", command.Context{ActiveThreadID: "s-nope"}, false},
		{"plugin.surf.show.silent", command.Context{}, true},
		{"plugin.surf.show.gated", s1, false},
		{"plugin.surf.gated-cmd", s1, false},
		{"plugin.surf.broken-when", s1, false},
		{"plugin.surf.on", command.Context{}, true},
	} {
		if got := avail(tt.name, tt.uctx); got != tt.want {
			t.Errorf("%s in %+v = %v, want %v", tt.name, tt.uctx, got, tt.want)
		}
	}
	if _, err := e.invoke("plugin.surf.broken-when", nil, s1); err == nil || !strings.Contains(err.Error(), "does not compile") {
		t.Errorf("broken when: %v", err)
	}
	p, _ := e.m.Snapshot().Plugin("surf")
	if !strings.Contains(strings.Join(p.Issues, "\n"), "commands[5].when:") {
		t.Errorf("issues %v", p.Issues)
	}

	// context/set for s-1 makes gated available there only, and says so on the bus.
	if _, err := e.invoke("plugin.surf.on", nil, s1); err != nil {
		t.Fatal(err)
	}
	e.waitAvailable("plugin.surf.show.gated", s1, true)
	if avail("plugin.surf.show.gated", s2) || !avail("plugin.surf.gated-cmd", s1) {
		t.Error("the fact leaked to s-2, or the command did not follow")
	}
	waitEvent(t, sub, func(ev plugin.Event) bool { _, ok := ev.(plugin.AvailabilityChanged); return ok })
	if a := e.m.SurfaceAvailable("surf", "gated", s2); a.Available || a.Unknown || !strings.Contains(a.Reason, "surf.on") {
		t.Errorf("s-2: %+v", a)
	}
	if _, err := e.invoke("plugin.surf.off", nil, s1); err != nil {
		t.Fatal(err)
	}
	e.waitAvailable("plugin.surf.show.gated", s1, false)

	// The show command emits the panel's ShowView with the thread.
	if _, err := e.invoke("plugin.surf.show.panel", nil, s1); err != nil {
		t.Fatal(err)
	}
	in := e.emit.Intents()
	if len(in) == 0 || in[len(in)-1].GetShowView().GetName() != "panel.plugin.surf.panel?thread=s-1" {
		t.Errorf("intents %v", in)
	}
}

func waitEvent(t *testing.T, sub *bus.Subscription[plugin.Event], cond func(plugin.Event) bool) {
	t.Helper()
	for {
		select {
		case ev := <-sub.C():
			if cond(ev) {
				return
			}
		case <-t.Context().Done():
			t.Fatal("the test ended waiting for the event")
		}
	}
}

func TestAsyncChecksFact(t *testing.T) {
	e := newSurfEnv(t, nil)
	sub := bus.Subscribe[plugin.Event](e.opts.Bus, 256)
	defer sub.Close()
	show, _ := e.reg.Get("plugin.surf.show.checks")
	if show.Available(s1) {
		t.Fatal("available before the checks are known")
	}
	if why := show.WhyUnavailable(s1); !strings.Contains(why, "not known yet") {
		t.Errorf("why %q", why)
	}
	if a := e.m.SurfaceAvailable("surf", "checks", s1); a.Available || !a.Unknown {
		t.Errorf("s-1 before the checks: %+v, want unknown", a)
	}
	if a := e.m.SurfaceAvailable("surf", "checks", command.Context{ActiveThreadID: "s-2"}); a.Available || a.Unknown || !strings.Contains(a.Reason, "no pull request") {
		t.Errorf("s-2 (no pull request): %+v", a)
	}
	e.facts.mu.Lock()
	e.facts.checks = []plugin.CheckRun{{Name: "test", App: "github-actions", URL: "https://github.com/o/r/actions/runs/1/job/2"}, {Name: "jenkins", URL: "https://ci.example/1"}}
	close(e.facts.release)
	e.facts.mu.Unlock()
	waitEvent(t, sub, func(ev plugin.Event) bool { _, ok := ev.(plugin.AvailabilityChanged); return ok })
	if !show.Available(s1) {
		t.Fatal("not available once the checks arrived")
	}
	w := e.watch("checks", s1)
	if w.key != "surf/checks/pr:o/r#1" {
		t.Errorf("key %s", w.key)
	}
	v := w.view("facts", contains("github-actions"))
	if !strings.Contains(string(v.JSON), `\"number\":1,\"repo\":\"o/r\"`) {
		t.Errorf("facts view %s", v.JSON)
	}
	e.facts.mu.Lock()
	if e.facts.fetches != 1 {
		t.Errorf("%d fetches", e.facts.fetches)
	}
	e.facts.mu.Unlock()
}

func TestInvokeAskAndToasts(t *testing.T) {
	e := newSurfEnv(t, nil)
	r, err := e.invoke("plugin.surf.ask", nil, command.Context{})
	if err != nil || !strings.Contains(r.Message, "asked the user to confirm thread.archive") {
		t.Fatalf("ask = %+v, %v", r, err)
	}
	var ask *v1.UiIntent_InvokeCommand
	for _, in := range e.emit.Intents() {
		if in.GetInvokeCommand() != nil {
			ask = in.GetInvokeCommand()
		}
	}
	if ask == nil || ask.GetName() != "thread.archive" || ask.GetCaller() != "plugin:surf" || ask.GetContext().GetActiveThreadId() != "s-1" {
		t.Errorf("intent %v", ask)
	}
	// The GUI re-invokes on this context: the question stays a plugin's.
	if got := ask.GetContext().GetOrigin(); got != command.OriginPlugin {
		t.Errorf("origin = %v, want the plugin's", got)
	}
	// The plugin returns the host's result as is: how many windows ask.
	if want := `{"windows":1}`; mustJSON(t, r) != want {
		t.Errorf("ask JSON = %s, want %s", mustJSON(t, r), want)
	}
	// No window to ask in, though a stream (a CLI events stream) receives intents: the
	// plugin gets confirmation-required as before.
	e.emit.OpenWindows = 0
	if _, err := e.invoke("plugin.surf.ask", nil, command.Context{}); err == nil || !strings.Contains(err.Error(), "asks the user first") {
		t.Errorf("no GUI: %v", err)
	}

	w := e.watch("panel", s1)
	w.view("first", contains("count 0"))
	if _, err := e.invoke("plugin.surf.toast", map[string]string{"instance": w.key}, command.Context{}); err != nil {
		t.Fatal(err)
	}
	u := w.until("toast", func(u plugin.SurfaceUpdate) bool { return u.Toast != nil })
	if u.Toast.Level != "error" || u.Toast.Text != "boom" || u.Toast.Description != "" {
		t.Errorf("toast %+v", u.Toast)
	}
}

// An open instance closes at once when its thread is archived (context-gone) or its
// when clause stops holding (unavailable), not after the idle grace; a watched one closed
// as unavailable reopens when the clause holds again.
func TestSurfaceCloseReasons(t *testing.T) {
	if plugin.DefaultSurfaceGrace != 10*time.Minute {
		t.Errorf("grace %s, want 10m", plugin.DefaultSurfaceGrace)
	}
	e := newSurfEnv(t, func(o *plugin.Options) { o.SurfaceGrace = time.Minute })
	s2 := command.Context{ActiveThreadID: "s-2"}

	// context-gone: s-1's panel, no longer watched, its thread archived.
	w := e.watch("panel", s1)
	w.view("first view", contains("count 0"))
	w.cancel()
	e.waitLog("visible=false")
	e.facts.mu.Lock()
	t1 := e.facts.threads["s-1"]
	t1.Archived = true
	e.facts.threads["s-1"] = t1
	e.facts.mu.Unlock()
	e.m.ContextsChanged()
	e.waitLog("host  closed surf/panel/thread:s-1 (context-gone: the thread was archived)")
	e.waitLog("log info closed instance=surf/panel/thread:s-1 reason=context-gone")
	if _, _, err := e.m.WatchSurface(context.Background(), plugin.SurfaceRef{Plugin: "surf", Surface: "panel", Context: s1}); !errors.Is(err, plugin.ErrFailedPrecondition) ||
		!strings.Contains(err.Error(), "the thread is archived") {
		t.Errorf("watching an archived thread's surface: %v", err)
	}

	// unavailable: s-2's gated surface, watched, when surf.on stops holding.
	if _, err := e.invoke("plugin.surf.on", nil, s2); err != nil {
		t.Fatal(err)
	}
	e.waitAvailable("plugin.surf.show.gated", s2, true)
	g := e.watch("gated", s2)
	g.view("gated view", contains("gated"))
	if _, err := e.invoke("plugin.surf.off", nil, s2); err != nil {
		t.Fatal(err)
	}
	st := g.state("closed", plugin.PhaseFailed)
	if !strings.Contains(st.Message, "closed: its condition does not hold here: surf.on") {
		t.Errorf("closed state %+v", st)
	}
	e.waitLog("host  closed surf/gated/thread:s-2 (unavailable: its condition does not hold here: surf.on)")
	if strings.Contains(e.logText("surf"), "closed surf/gated/thread:s-2 (no viewer") {
		t.Error("closed for idle")
	}
	// The clause holds again: its watcher gets it back.
	if _, err := e.invoke("plugin.surf.on", nil, s2); err != nil {
		t.Fatal(err)
	}
	g.state("reopened", plugin.PhaseLive)
	e.eventually("a second surface/open", func() bool { return strings.Count(e.logText("surf"), "host  opened surf/gated/thread:s-2") == 2 })
}

// A thread's surface reopens in the thread's current context: moved to another
// project, the plugin's surface/open names the new one.
func TestSurfaceReopensInTheCurrentContext(t *testing.T) {
	e := newSurfEnv(t, nil)
	s2 := command.Context{ActiveThreadID: "s-2"}
	w := e.watch("panel", s2)
	w.view("first view", contains("count 0"))
	e.waitLog("instance=surf/panel/thread:s-2 project=p-1 thread=s-2")
	w.cancel()
	e.waitLog("host  closed surf/panel/thread:s-2 (no viewer for")
	e.facts.mu.Lock()
	t2 := e.facts.threads["s-2"]
	t2.ProjectID = "p-2"
	e.facts.threads["s-2"] = t2
	e.facts.mu.Unlock()
	w = e.watch("panel", s2)
	w.state("reopened", plugin.PhaseLive)
	e.waitLog("instance=surf/panel/thread:s-2 project=p-2 thread=s-2")
}

// A plugin shows its first view before it answers surface/open and takes no act until it
// has: an act on that view waits for the answer.
func TestSurfaceActWhileOpening(t *testing.T) {
	e := newSurfEnv(t, nil)
	w := e.watch("slowopen", s1)
	w.view("the view sent while opening", contains("count 0"))
	if _, err := e.act(w.key, plugin.ActRequest{Action: "inc"}); err != nil {
		t.Fatal(err)
	}
	w.view("after the act", contains("count 1"))
}

// mustJSON is r's JSON as the CLI prints it.
func mustJSON(t *testing.T, r command.Result) string {
	t.Helper()
	js, err := r.EncodeJSON()
	if err != nil {
		t.Fatal(err)
	}
	return js
}
