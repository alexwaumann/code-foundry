package command_test

import (
	"context"
	"errors"
	"slices"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
)

// twoThreads is space sp-main with self's tab in p-main and other's in p-two, side by side.
func twoThreads() *core.State {
	st := oneSpace(threadTab("t-s", self))
	st.Spaces[0].Root = &core.Node{T: core.NodeSplit, ID: "s-1", Dir: core.Row, Sizes: []float64{0.5, 0.5}, Kids: []*core.Node{
		st.Spaces[0].Root,
		{T: core.NodePane, ID: "p-two", Active: "t-o", Tabs: []*core.Tab{threadTab("t-o", other)}},
	}}
	return st
}

// artifact.open and page.open take the whole place, as thread.open does: a place in a strip,
// a new pane beside a pane, a tab or a thread on any edge and at a size, or on an outer edge.
func TestArtifactAndPageOpenTakeThePlace(t *testing.T) {
	verbs := []struct {
		name string
		args map[string]string
	}{
		{"artifact.open", map[string]string{"artifact": pageArtifact}},
		{"page.open", map[string]string{"path": "/wt/usage.html"}},
	}
	newPane := func(t *testing.T, st *core.State, tab string) *core.Node {
		t.Helper()
		_, p, _ := st.FindTab(tab)
		if p == nil || p.ID == "p-main" || p.ID == "p-two" || len(p.Tabs) != 1 {
			t.Fatalf("tab %s is in %+v; want a new pane of its own", tab, p)
		}
		return p
	}
	tests := []struct {
		name  string
		place map[string]string
		check func(t *testing.T, st *core.State, tab string)
		code  connect.Code
	}{
		{name: "a place in another thread's strip", place: map[string]string{"pane": "p-two", "index": "0"},
			check: func(t *testing.T, st *core.State, tab string) {
				if _, p := st.FindPane("p-two"); p.Tabs[0].ID != tab {
					t.Errorf("p-two %v; want the tab first", p.Tabs)
				}
			}},
		{name: "below a tab's pane", place: map[string]string{"beside": "t-o", "edge": "bottom"},
			check: func(t *testing.T, st *core.State, tab string) {
				p := newPane(t, st, tab)
				if ids := core.PaneIDs(st.Space("sp-main").Root); !slices.Equal(ids, []string{"p-main", "p-two", p.ID}) {
					t.Errorf("panes %v; want the new one after p-two", ids)
				}
			}},
		{name: "beside another thread, on its right", place: map[string]string{"beside": other},
			check: func(t *testing.T, st *core.State, tab string) {
				p := newPane(t, st, tab)
				if ids := core.PaneIDs(st.Space("sp-main").Root); !slices.Equal(ids, []string{"p-main", "p-two", p.ID}) {
					t.Errorf("panes %v; want the new one right of other's", ids)
				}
			}},
		{name: "left of another thread, by the end of its id, at a size", place: map[string]string{"beside": other[len(other)-6:], "edge": "left", "size": "0.25"},
			check: func(t *testing.T, st *core.State, tab string) {
				p := newPane(t, st, tab)
				if ids := core.PaneIDs(st.Space("sp-main").Root); !slices.Equal(ids, []string{"p-main", p.ID, "p-two"}) {
					t.Errorf("panes %v; want the new one between", ids)
				}
			}},
		{name: "on the outer top edge", place: map[string]string{"outer": "top"},
			check: func(t *testing.T, st *core.State, tab string) {
				root := st.Space("sp-main").Root
				if root.Dir != core.Col || newPane(t, st, tab) != root.Kids[0] {
					t.Errorf("root %+v; want the tab's pane above the rest", root)
				}
			}},
		{name: "beside a thread whose tab is not open", place: map[string]string{"beside": "s-cccccccccccc"}, code: connect.CodeNotFound},
		{name: "two places", place: map[string]string{"beside": other, "outer": "top"}, code: connect.CodeInvalidArgument},
	}
	for _, v := range verbs {
		for _, tt := range tests {
			t.Run(v.name+"/"+tt.name, func(t *testing.T) {
				th := richThread()
				th.Id = self
				th.CheckoutPaths = []*v1.ThreadCheckoutPath{{ProjectId: "r1", Path: "/wt"}}
				store := layouttest.New(nil)
				store.Put(twoThreads())
				if err := store.SetViewport("", layoutstore.Viewport{Width: 1600, Height: 1000}); err != nil {
					t.Fatal(err)
				}
				reg, _ := panelRegistryWith(t, &commandtest.Thread{Current: th}, panelDeps{
					windows:   1,
					artifacts: someArtifacts(),
					files:     &commandtest.Files{Files: []string{"/wt/usage.html"}, Contents: map[string]string{"/wt/usage.html": "<p>hi</p>"}},
					layout:    store,
				})
				args := map[string]string{"thread": self}
				if v.name == "artifact.open" {
					args = map[string]string{}
				}
				for _, m := range []map[string]string{v.args, tt.place} {
					for k, val := range m {
						args[k] = val
					}
				}
				rev := store.Snapshot().Rev
				res, err := reg.Invoke(context.Background(), command.Context{ActiveThreadID: self}, v.name, args)
				if tt.code != 0 {
					if connect.CodeOf(err) != tt.code && !(tt.code == connect.CodeInvalidArgument && errors.Is(err, command.ErrInvalidArgs)) {
						t.Fatalf("err %v; want %v", err, tt.code)
					}
					if store.Snapshot().Rev != rev {
						t.Error("a refused place changed the layout")
					}
					return
				}
				if err != nil {
					t.Fatal(err)
				}
				tb := opened(t, reg, res)
				tt.check(t, store.Snapshot().State, tb.ID)
			})
		}
	}
}

// thread.open --beside a tab without an edge opens a new pane on the right of that tab's pane, as its
// help says; with an edge, --beside also names a thread.
func TestThreadOpenBesideATabOrAThread(t *testing.T) {
	for _, tt := range []struct {
		name string
		args map[string]string
		want []string // the panes of sp-main after, "new" for the thread's
	}{
		{"beside a tab", map[string]string{"beside": "t-s"}, []string{"p-main", "new", "p-two"}},
		{"below a thread", map[string]string{"beside": other, "edge": "bottom"}, []string{"p-main", "p-two", "new"}},
		{"left of a thread", map[string]string{"beside": other, "edge": "left"}, []string{"p-main", "new", "p-two"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newLayoutFixture(t).wide(t)
			f.store.Put(twoThreads())
			args := map[string]string{"thread": "s-new000000003"}
			for k, v := range tt.args {
				args[k] = v
			}
			f.must(t, fromApp, "thread.open", args)
			st := f.state()
			tab := openThreadTab(st, "s-new000000003")
			got := core.PaneIDs(st.Space("sp-main").Root)
			if p := paneOfTab(st, tab); p != "p-main" && p != "p-two" {
				got[slices.Index(got, p)] = "new"
			}
			if !slices.Equal(got, tt.want) {
				t.Errorf("panes %v; want %v", got, tt.want)
			}
		})
	}
}
