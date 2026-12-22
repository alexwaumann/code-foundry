package plugin_test

import (
	"context"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// modelSurface is a page of a plugin with a backend: "next" gives it another model,
// "other" puts another page in its place, and "exit" ends the backend.
type modelSurface struct {
	still
	host *pluginsdk.Host
	inst string
	n    int
}

func newModelSurface(ctx context.Context, h *pluginsdk.Host, open pluginsdk.SurfaceOpen) (pluginsdk.Surface, error) {
	s := &modelSurface{host: h, inst: open.Instance}
	return s, s.show(ctx, "page")
}

func (s *modelSurface) show(ctx context.Context, key string) error {
	return s.host.UpdatePage(ctx, s.inst, pluginsdk.Page{Key: key, Title: "Page", Model: s.n,
		Actions: []pluginsdk.PageAction{{Name: "next", Label: "Next"}, {Name: "other", Label: "Other"}, {Name: "exit", Label: "Exit"}}})
}

func (s *modelSurface) Act(ctx context.Context, act pluginsdk.SurfaceAct) error {
	s.n++
	switch act.Name {
	case "exit":
		os.Exit(3)
	case "other":
		return s.show(ctx, "other")
	}
	return s.show(ctx, "page")
}

// onBothPages runs a test of what a page may do in the app on one of a plugin without a backend
// and on one of a plugin that has a Go backend, where it is the same.
func onBothPages(t *testing.T, test func(t *testing.T, backend bool)) {
	t.Helper()
	for _, backend := range []bool{false, true} {
		t.Run(map[bool]string{false: "frontend", true: "backend"}[backend], func(t *testing.T) { test(t, backend) })
	}
}

// What a page reads and watches goes on while its backend sends it other models. It ends with
// the page: a hidden tab, another page in its place, a backend that crashed, was restarted or
// is off. The page that is there after that has its own.
func TestBackendPageReads(t *testing.T) {
	act := func(e *env, page plugin.FrontendCall, action string) error {
		_, err := e.m.Act(context.Background(), plugin.ActRequest{Instance: page.Instance, Action: action})
		return err
	}
	// The same page, whose backend starts with another model than it ended with.
	same := func(_ *env, page plugin.FrontendCall, tab *watcher) plugin.FrontendCall {
		page.Version = tab.view("the page again", func(v *plugin.SurfaceView) bool { return v.Version > page.Version+1 }).Version
		return page
	}
	renewed := func(_ *env, page plugin.FrontendCall, tab *watcher) plugin.FrontendCall {
		v := tab.view("the next page", func(v *plugin.SurfaceView) bool { return v.PreferencesID != page.Binding })
		return plugin.FrontendCall{Instance: page.Instance, Binding: v.PreferencesID, Version: v.Version}
	}
	for who, tc := range map[string]struct {
		end func(e *env, page plugin.FrontendCall, tab *watcher) error
		// next is the page that is open after it, if one is.
		next func(e *env, page plugin.FrontendCall, tab *watcher) plugin.FrontendCall
	}{
		"hidden tab": {
			func(_ *env, _ plugin.FrontendCall, tab *watcher) error { tab.cancel(); return nil },
			func(e *env, _ plugin.FrontendCall, _ *watcher) plugin.FrontendCall {
				page, _ := e.openPage("detail", "s-1")
				return page
			},
		},
		"another page": {func(e *env, page plugin.FrontendCall, _ *watcher) error { return act(e, page, "other") }, renewed},
		"crash": {func(e *env, page plugin.FrontendCall, _ *watcher) error {
			_ = act(e, page, "exit")
			return nil
		}, same},
		"restart": {func(e *env, _ plugin.FrontendCall, _ *watcher) error {
			_, err := e.m.Restart(context.Background(), "demo")
			return err
		}, renewed},
		"disabled": {func(e *env, _ plugin.FrontendCall, _ *watcher) error {
			_, err := e.m.Disable(context.Background(), "demo")
			return err
		}, nil},
	} {
		t.Run(who, func(t *testing.T) {
			var calls atomic.Int32
			e := withBranches(t, numbered(&calls))
			e.backend = true
			_, page, tab, call := e.frontendCalls()
			w, err := e.m.WatchFrontendResources(t.Context(), page, "s")
			f := followPage(t, e.m, w, "s", err)
			f.change(nil, branch(1))
			f.want("at first", map[uint64]string{1: `{"n":1}`})

			if err := act(e, page, "next"); err != nil {
				t.Fatal(err)
			}
			v := tab.view("another model", func(v *plugin.SurfaceView) bool { return v.Version > page.Version })
			if v.PreferencesID != page.Binding {
				t.Fatal("another model made another page")
			}
			e.touch("topic")
			f.want("after another model", map[uint64]string{1: `{"n":2}`})
			call(page, true, "test.branch", branchArgs, nil)
			future := page
			future.Version = v.Version + 1
			call(future, true, "test.branch", branchArgs, plugin.ErrFailedPrecondition)

			if err := tc.end(e, page, tab); err != nil {
				t.Fatal(err)
			}
			select {
			case <-f.Over():
			case <-time.After(5 * time.Second):
				t.Fatal("the watches go on")
			}
			if tc.next == nil {
				call(page, true, "test.branch", branchArgs, plugin.ErrFailedPrecondition)
				call(page, false, "thread.pin", `{"pinned":true}`, plugin.ErrFailedPrecondition)
				return
			}
			next := tc.next(e, page, tab)
			if next.Binding != page.Binding {
				call(page, true, "test.branch", branchArgs, plugin.ErrFailedPrecondition)
			}
			call(next, true, "test.branch", branchArgs, nil)
			w, err = e.m.WatchFrontendResources(t.Context(), next, "next")
			f = followPage(t, e.m, w, "next", err)
			f.change(nil, branch(1))
			f.next()
		})
	}
}
