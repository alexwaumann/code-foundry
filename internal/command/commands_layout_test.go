package command_test

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The callers a layout verb tells apart: the app (a view), the user's own CLI (no view, no
// thread) and a thread's CLI (no view, the thread it runs in).
var (
	fromApp    = command.Context{Window: true, ActiveView: "thread", ActiveThreadID: "s-aaaa00000001"}
	fromCLI    = command.Context{Origin: command.OriginCLI}
	fromThread = command.Context{Origin: command.OriginCLI, ActiveThreadID: "s-me0000000001"}
)

// seeded is a layout with two spaces. Main: thread A's tab and the Pull Requests page in
// p-left (A focused), A's diff in p-right. Two: one pane with the Projects page.
//
//	Main  row s-root [0.6 0.4]
//	  p-left   * t-a (thread s-aaaa00000001), t-prs (prs)
//	  p-right  * t-diff (diff of s-aaaa00000001)
//	Two   p-two * t-proj (projects)
func seeded() *core.State {
	return &core.State{
		V: core.Version, CurrentSpace: "sp-main", DefaultSpace: "sp-main",
		Spaces: []*core.Space{
			{
				ID: "sp-main", Name: "Main", Focus: "p-left", MRU: []string{"t-a", "t-diff"},
				Root: &core.Node{T: core.NodeSplit, ID: "s-root", Dir: core.Row, Sizes: []float64{0.6, 0.4}, Kids: []*core.Node{
					{T: core.NodePane, ID: "p-left", Active: "t-a", Tabs: []*core.Tab{
						{ID: "t-a", Kind: "thread", Thread: "s-aaaa00000001", Key: "thread:s-aaaa00000001"},
						{ID: "t-prs", Kind: "prs", Key: "prs"},
					}},
					{T: core.NodePane, ID: "p-right", Active: "t-diff", Tabs: []*core.Tab{
						{ID: "t-diff", Kind: "diff", Thread: "s-aaaa00000001", Key: "diff:s-aaaa00000001:pj-1:/w", Params: map[string]string{"project": "pj-1", "worktree": "/w"}},
					}},
				}},
			},
			{
				ID: "sp-two", Name: "Two", Focus: "p-two",
				Root: &core.Node{T: core.NodePane, ID: "p-two", Active: "t-proj", Tabs: []*core.Tab{{ID: "t-proj", Kind: "projects", Key: "projects"}}},
			},
		},
	}
}

type layoutFixture struct {
	reg    *command.Registry
	store  *layouttest.Fake
	thread *commandtest.Thread
	// terminals: what runs in them, which closing their tabs asks about (tab.close).
	terminals *commandtest.Terminal
}

// fixtureTerminals: a program runs in term-t-t1, term-t-t2 and term-x; term-t-t3 is a shell at its prompt.
func fixtureTerminals() *commandtest.Terminal {
	return &commandtest.Terminal{Terminals: []*v1.Terminal{
		{Id: "term-t-t1", Foreground: "make gui-e2e"},
		{Id: "term-t-t2", Foreground: "go test ./..."},
		{Id: "term-t-t3"},
		{Id: "x", Foreground: "make gui-e2e"},
	}}
}

func newLayoutFixture(t *testing.T) layoutFixture {
	t.Helper()
	f := layoutFixture{reg: newRegistry(), store: layouttest.New(nil), thread: &commandtest.Thread{}, terminals: fixtureTerminals()}
	if err := command.RegisterLayout(f.reg, command.LayoutDeps{Layout: f.store, Thread: f.thread, Terminal: f.terminals}); err != nil {
		t.Fatal(err)
	}
	f.store.Put(seeded())
	return f
}

func (f layoutFixture) run(t *testing.T, uctx command.Context, name string, args map[string]string, opts ...command.InvokeOption) (command.Result, error) {
	t.Helper()
	return f.reg.Invoke(context.Background(), uctx, name, args, opts...)
}

func (f layoutFixture) must(t *testing.T, uctx command.Context, name string, args map[string]string, opts ...command.InvokeOption) command.Result {
	t.Helper()
	res, err := f.run(t, uctx, name, args, opts...)
	if err != nil {
		t.Fatalf("%s %v: %v", name, args, err)
	}
	return res
}

func (f layoutFixture) state() *core.State { return f.store.Snapshot().State }

// wide gives the fixture a pane area wide enough for a third column of panes at their 480px
// minimum (the default 1180 is not).
func (f layoutFixture) wide(t *testing.T) layoutFixture {
	t.Helper()
	if err := f.store.SetViewport("", layoutstore.Viewport{Width: 1600, Height: 1000}); err != nil {
		t.Fatal(err)
	}
	return f
}

// focus is the current space, its focused pane and that pane's active tab.
func (f layoutFixture) focus() string {
	st := f.state()
	sp := st.Space(st.CurrentSpace)
	_, p := st.FindPane(sp.Focus)
	return sp.ID + "/" + p.ID + "/" + p.Active
}

func paneOfTab(st *core.State, tab string) string {
	_, p, _ := st.FindTab(tab)
	if p == nil {
		return ""
	}
	return p.ID
}

// From inside a thread a verb acts only on the ids it is given: the user's focus is no
// default. The same calls from the user act on the focus.
func TestLayoutRefusesImplicitIDsFromAThread(t *testing.T) {
	tests := []struct {
		name string
		args map[string]string
	}{
		{"tab.close", nil},
		{"pane.close", nil},
		{"tab.move", map[string]string{"edge": "right"}},
		{"tab.focus", map[string]string{"step": "next"}},
		{"pane.move", map[string]string{"direction": "right"}},
		{"space.rename", map[string]string{"name": "Mine"}},
		{"space.remove", nil},
		{"tab.close", map[string]string{"others": "true"}},
		{"thread.space.move", map[string]string{"space": "Two"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newLayoutFixture(t)
			before := f.store.Snapshot().Rev
			_, err := f.run(t, fromThread, tt.name, tt.args, command.Confirmed(true))
			if !errors.Is(err, command.ErrInvalidArgs) || !strings.Contains(err.Error(), "from inside a thread, name the") {
				t.Fatalf("err = %v; want the refusal", err)
			}
			if f.store.Snapshot().Rev != before {
				t.Error("a refused call changed the layout")
			}
		})
	}
}

// A verb that only moves the focus is refused from a thread or a page without --focus, and runs
// with it.
func TestLayoutFocusOnlyVerbsFromAThread(t *testing.T) {
	for _, tt := range []struct {
		name string
		args map[string]string
		want string
	}{
		{"space.focus", map[string]string{"space": "Two"}, "sp-two/p-two/t-proj"},
		{"pane.focus", map[string]string{"pane": "p-right"}, "sp-main/p-right/t-diff"},
		{"pane.focus", map[string]string{"direction": "right", "pane": "p-left"}, "sp-main/p-right/t-diff"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newLayoutFixture(t)
			_, err := f.run(t, fromThread, tt.name, tt.args)
			if connect.CodeOf(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), "--focus") {
				t.Fatalf("err = %v; want a refusal naming --focus", err)
			}
			// A page has focus only just after a click in it, and says so.
			_, err = f.run(t, fromPage, tt.name, tt.args)
			if connect.CodeOf(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), "after a click") {
				t.Fatalf("page: err = %v; want a refusal naming the click", err)
			}
			args := map[string]string{"focus": "true"}
			for k, v := range tt.args {
				args[k] = v
			}
			f.must(t, fromThread, tt.name, args)
			if got := f.focus(); got != tt.want {
				t.Errorf("focus %s; want %s", got, tt.want)
			}
		})
	}
}

// From a thread the verbs never take the user's focus: a tab moved into the focused pane
// waits behind the focused tab, one moved elsewhere is active in its own pane, and a thread
// opened elsewhere does not switch spaces. --focus takes it.
func TestLayoutVerbsFromAThreadKeepTheFocus(t *testing.T) {
	f := newLayoutFixture(t)
	f.must(t, fromThread, "tab.move", map[string]string{"tab": "t-diff", "pane": "p-left"})
	st := f.state()
	if f.focus() != "sp-main/p-left/t-a" || paneOfTab(st, "t-diff") != "p-left" {
		t.Fatalf("focus %s, diff in %s", f.focus(), paneOfTab(st, "t-diff"))
	}
	f.must(t, fromThread, "tab.move", map[string]string{"tab": "t-prs", "outer": "bottom"})
	st = f.state()
	_, p := st.FindPane(paneOfTab(st, "t-prs"))
	if f.focus() != "sp-main/p-left/t-a" || p.Active != "t-prs" {
		t.Fatalf("focus %s; prs pane active %s", f.focus(), p.Active)
	}
	// A thread living in Two opens there without switching spaces.
	f.must(t, fromCLI, "thread.space.move", map[string]string{"thread": "s-bbbb00000002", "space": "Two"})
	f.must(t, fromThread, "thread.open", map[string]string{"thread": "s-bbbb00000002"})
	if f.focus() != "sp-main/p-left/t-a" {
		t.Fatalf("focus %s after thread.open from a thread", f.focus())
	}
	f.must(t, fromThread, "thread.open", map[string]string{"thread": "s-bbbb00000002", "focus": "true"})
	if got := f.focus(); !strings.HasPrefix(got, "sp-two/p-two/") || got == "sp-two/p-two/t-proj" {
		t.Fatalf("focus %s after thread.open --focus", got)
	}
}

// The user's verbs act on the focus and take it.
func TestLayoutUserVerbs(t *testing.T) {
	f := newLayoutFixture(t)
	// Next Tab goes round the focused pane's strip.
	f.must(t, fromApp, "tab.focus", map[string]string{"step": "next"})
	if f.focus() != "sp-main/p-left/t-prs" {
		t.Fatalf("after the next: %s", f.focus())
	}
	f.must(t, fromApp, "tab.focus", map[string]string{"step": "next"})
	f.must(t, fromApp, "tab.focus", map[string]string{"step": "previous"})
	if f.focus() != "sp-main/p-left/t-prs" {
		t.Fatalf("after next, previous: %s", f.focus())
	}
	// Direction keys use the stored layout: right of p-left is p-right, nothing left of it.
	f.must(t, fromApp, "pane.focus", map[string]string{"direction": "right"})
	if f.focus() != "sp-main/p-right/t-diff" {
		t.Fatalf("after pane.focus right: %s", f.focus())
	}
	res := f.must(t, fromCLI, "pane.focus", map[string]string{"direction": "right"})
	if !strings.Contains(res.Message, "no pane right of pane p-right") {
		t.Errorf("nothing to the right: %q", res.Message)
	}
	if res := f.must(t, fromApp, "pane.focus", map[string]string{"direction": "right"}); res.Message != "" {
		t.Errorf("the app says nothing for a key with nothing to do: %q", res.Message)
	}
	// pane.move left swaps the focused pane with its neighbour; the focus stays on it.
	f.must(t, fromApp, "pane.move", map[string]string{"direction": "left"})
	if root := f.state().Space("sp-main").Root; root.Kids[0].ID != "p-right" || f.focus() != "sp-main/p-right/t-diff" {
		t.Fatalf("after pane.move left: %v %s", core.PaneIDs(root), f.focus())
	}
	// An edge alone takes the focused tab off into a new pane.
	f.must(t, fromApp, "pane.focus", map[string]string{"pane": "p-left"})
	f.must(t, fromApp, "tab.move", map[string]string{"edge": "bottom"})
	st := f.state()
	if paneOfTab(st, "t-prs") == "p-left" || len(core.Panes(st.Space("sp-main").Root)) != 3 {
		t.Fatalf("after tab.move --edge: %v", core.PaneIDs(st.Space("sp-main").Root))
	}
	if _, err := f.run(t, fromApp, "tab.move", map[string]string{"edge": "right"}); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("split a pane of one tab: %v", err)
	}
}

// tab.close on a thread's tab closes the thread from its space (its linked tabs are kept),
// and pane.close closes the threads in it the same way.
func TestLayoutCloseThreads(t *testing.T) {
	f := newLayoutFixture(t)
	res := f.must(t, fromCLI, "tab.close", map[string]string{"tab": "t-a"})
	if got := f.store.Ops(); got[len(got)-1] != "close_thread" || !strings.Contains(res.Message, "1 linked tab of its thread remembered") {
		t.Fatalf("ops %v, %q", got, res.Message)
	}
	if paneOfTab(f.state(), "t-diff") != "" {
		t.Error("the diff stayed open")
	}
	res = f.must(t, fromCLI, "thread.open", map[string]string{"thread": "s-aaaa00000001"})
	if paneOfTab(f.state(), "t-diff") == "" || !strings.Contains(res.Message, "1 linked tab came back") {
		t.Fatalf("reopen: %q", res.Message)
	}
	threadPane := paneOfTab(f.state(), "t-a")
	res = f.must(t, fromCLI, "pane.close", map[string]string{"pane": threadPane})
	if ts := f.state().Threads["s-aaaa00000001"]; ts == nil || ts.Remembered == nil || len(ts.Remembered.Tabs) != 1 {
		t.Fatalf("pane.close did not remember the diff: %+v (%q)", ts, res.Message)
	}
	// --thread active is the active thread; with no tab open it is not found.
	if _, err := f.run(t, fromApp, "tab.close", map[string]string{"thread": "active"}); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("close a closed thread: %v", err)
	}
}

// The argument shapes a model uses: tab.move and pane.move take exactly one
// destination, pane.resize a pane and its share, or a split and its shares.
func TestLayoutArgumentShapes(t *testing.T) {
	tests := []struct {
		name string
		cmd  string
		args map[string]string
		code connect.Code // 0: succeeds
		pane func(*core.State) bool
	}{
		{"tab into a strip at an index", "tab.move", map[string]string{"tab": "t-diff", "pane": "p-left", "index": "0"}, 0,
			func(st *core.State) bool { _, p := st.FindPane("p-left"); return p.Tabs[0].ID == "t-diff" }},
		{"tab split off beside a pane", "tab.move", map[string]string{"tab": "t-prs", "beside": "p-right", "edge": "bottom", "size": "0.3"}, 0,
			func(st *core.State) bool {
				p := paneOfTab(st, "t-prs")
				return p != "p-left" && p != "p-right" && len(core.Panes(st.Space("sp-main").Root)) == 3
			}},
		{"tab onto the outer edge", "tab.move", map[string]string{"tab": "t-prs", "outer": "left"}, 0,
			func(st *core.State) bool { return core.Panes(st.Space("sp-main").Root)[0].Tabs[0].ID == "t-prs" }},
		{"tab to another space", "tab.move", map[string]string{"tab": "t-prs", "space": "Two"}, 0,
			func(st *core.State) bool { return paneOfTab(st, "t-prs") == "p-two" }},
		{"a thread's tab to another space", "tab.move", map[string]string{"tab": "t-a", "space": "Two"}, connect.CodeFailedPrecondition, nil},
		{"tab with no destination", "tab.move", map[string]string{"tab": "t-prs"}, connect.CodeInvalidArgument, nil},
		{"tab with two destinations", "tab.move", map[string]string{"tab": "t-prs", "pane": "p-right", "outer": "left"}, connect.CodeInvalidArgument, nil},
		{"tab beside a tab, on the right", "tab.move", map[string]string{"tab": "t-prs", "beside": "t-diff"}, 0,
			func(st *core.State) bool {
				panes := core.Panes(st.Space("sp-main").Root)
				return len(panes) == 3 && panes[2].Tabs[0].ID == "t-prs"
			}},
		{"tab beside nothing there is", "tab.move", map[string]string{"tab": "t-prs", "beside": "t-nope"}, connect.CodeNotFound, nil},
		{"--edge with --pane", "tab.move", map[string]string{"tab": "t-prs", "pane": "p-right", "edge": "top"}, connect.CodeInvalidArgument, nil},
		{"--index without --pane", "tab.move", map[string]string{"tab": "t-prs", "outer": "left", "index": "0"}, connect.CodeInvalidArgument, nil},
		{"--size without a new pane", "tab.move", map[string]string{"tab": "t-prs", "pane": "p-right", "size": "0.3"}, connect.CodeInvalidArgument, nil},
		{"a bad size", "tab.move", map[string]string{"tab": "t-prs", "outer": "left", "size": "2"}, connect.CodeInvalidArgument, nil},
		{"an unknown tab", "tab.move", map[string]string{"tab": "t-nope", "pane": "p-left"}, connect.CodeNotFound, nil},
		{"pane beside a pane", "pane.move", map[string]string{"pane": "p-right", "beside": "p-left", "edge": "left"}, 0,
			func(st *core.State) bool { return core.PaneIDs(st.Space("sp-main").Root)[0] == "p-right" }},
		{"pane into a strip", "pane.move", map[string]string{"pane": "p-right", "into": "p-left", "index": "1"}, 0,
			func(st *core.State) bool { _, p := st.FindPane("p-left"); return p.Tabs[1].ID == "t-diff" }},
		{"pane onto the outer edge", "pane.move", map[string]string{"pane": "p-right", "outer": "top"}, 0,
			func(st *core.State) bool { return st.Space("sp-main").Root.Dir == core.Col }},
		{"a pane without a thread to another space", "pane.move", map[string]string{"pane": "p-two", "space": "Main"}, 0,
			func(st *core.State) bool { return paneOfTab(st, "t-proj") == "p-two" && st.Space("sp-two").Root == nil }},
		{"pane with no destination", "pane.move", map[string]string{"pane": "p-right"}, connect.CodeInvalidArgument, nil},
		{"pane beside a tab's pane, on the right", "pane.move", map[string]string{"pane": "p-left", "beside": "t-diff"}, 0,
			func(st *core.State) bool { return core.PaneIDs(st.Space("sp-main").Root)[1] == "p-left" }},
		{"pane with a direction and a place", "pane.move", map[string]string{"pane": "p-right", "direction": "left", "outer": "top"}, connect.CodeInvalidArgument, nil},
		{"pane.focus with nothing", "pane.focus", map[string]string{"focus": "true"}, connect.CodeInvalidArgument, nil},
		{"tab.focus with nothing", "tab.focus", nil, connect.CodeInvalidArgument, nil},
		{"tab.focus with a tab and a step", "tab.focus", map[string]string{"tab": "t-prs", "step": "next"}, connect.CodeInvalidArgument, nil},
		{"tab.focus next in a pane", "tab.focus", map[string]string{"pane": "p-left", "step": "next", "focus": "true"}, 0,
			func(st *core.State) bool { _, p := st.FindPane("p-left"); return p.Active == "t-prs" }},
		{"resize a split", "pane.resize", map[string]string{"pane": "s-root", "size": "0.25, 0.75"}, 0,
			func(st *core.State) bool { return st.Space("sp-main").Root.Sizes[0] == 0.25 }},
		{"resize a pane", "pane.resize", map[string]string{"pane": "p-right", "size": "0.75"}, 0,
			func(st *core.State) bool { return st.Space("sp-main").Root.Sizes[0] == 0.25 }},
		{"resize a pane that has its space to itself", "pane.resize", map[string]string{"pane": "p-two", "size": "0.5"}, connect.CodeFailedPrecondition, nil},
		{"resize a pane to all of it", "pane.resize", map[string]string{"pane": "p-right", "size": "1"}, connect.CodeInvalidArgument, nil},
		{"resize a pane with two shares", "pane.resize", map[string]string{"pane": "p-right", "size": "0.5,0.5"}, connect.CodeInvalidArgument, nil},
		{"resize with the wrong count", "pane.resize", map[string]string{"pane": "s-root", "size": "1,1,1"}, connect.CodeInvalidArgument, nil},
		{"resize with words", "pane.resize", map[string]string{"pane": "s-root", "size": "half,half"}, connect.CodeInvalidArgument, nil},
		{"resize by a suffix of the split id", "pane.resize", map[string]string{"pane": "root", "size": "1,3"}, 0,
			func(st *core.State) bool { return st.Space("sp-main").Root.Sizes[0] == 0.25 }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newLayoutFixture(t).wide(t)
			_, err := f.run(t, fromThread, tt.cmd, tt.args)
			if tt.code != 0 {
				if connect.CodeOf(err) != tt.code && !(tt.code == connect.CodeInvalidArgument && errors.Is(err, command.ErrInvalidArgs)) {
					t.Fatalf("err = %v; want %v", err, tt.code)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !tt.pane(f.state()) {
				t.Errorf("layout after: %s", f.must(t, fromCLI, "layout.get", nil).Message)
			}
		})
	}
}

// Spaces: new, rename, switch by name and by index, reorder, remove with its threads moved
// or archived.
func TestLayoutSpaces(t *testing.T) {
	f := newLayoutFixture(t)
	f.must(t, fromCLI, "space.new", map[string]string{"name": "Review"})
	st := f.state()
	if len(st.Spaces) != 3 || st.Spaces[2].Name != "Review" || st.CurrentSpace != st.Spaces[2].ID {
		t.Fatalf("space.new from the user: %+v current %s", st.Spaces, st.CurrentSpace)
	}
	review := st.Spaces[2].ID
	f.must(t, fromThread, "space.new", map[string]string{"name": "Quiet"})
	if f.state().CurrentSpace != review {
		t.Fatal("space.new from a thread switched spaces")
	}
	f.must(t, fromCLI, "space.rename", map[string]string{"name": "Code review"})
	if f.state().Space(review).Name != "Code review" {
		t.Fatal("space.rename did not rename the current space")
	}
	f.must(t, fromApp, "space.focus", map[string]string{"index": "1"})
	if f.state().CurrentSpace != "sp-main" {
		t.Fatal("space.focus --index 1")
	}
	f.must(t, fromApp, "space.focus", map[string]string{"space": "code REVIEW"})
	if f.state().CurrentSpace != review {
		t.Fatal("space.focus by name")
	}
	if _, err := f.run(t, fromApp, "space.focus", map[string]string{"index": "9"}); !errors.Is(err, command.ErrInvalidArgs) {
		t.Errorf("space.focus --index 9: %v", err)
	}
	f.must(t, fromThread, "space.move", map[string]string{"space": "Quiet", "index": "1"})
	if f.state().Spaces[0].Name != "Quiet" {
		t.Fatalf("space.move: %v", f.state().Spaces)
	}

	// Remove Two with its thread moved to Main; then Main with its threads archived.
	f.thread.Others = []*v1.Thread{{Id: "s-aaaa00000001"}, {Id: "s-bbbb00000002"}}
	f.must(t, fromCLI, "thread.space.move", map[string]string{"thread": "s-bbbb00000002", "space": "Two"})
	_, err := f.run(t, fromCLI, "space.remove", map[string]string{"space": "Two", "to": "Main"})
	var ce *command.ConfirmError
	if !errors.As(err, &ce) || ce.Text() != "Remove the space “Two”?\nIts tab closes, and its thread moves to “Main”." {
		t.Fatalf("space.remove asks: %v", err)
	}
	f.must(t, fromCLI, "space.remove", map[string]string{"space": "Two", "to": "Main"}, command.Confirmed(true))
	st = f.state()
	if st.Space("sp-two") != nil || st.SpaceOf("s-bbbb00000002") != "sp-main" {
		t.Fatalf("after removing Two: %v, b in %s", st.Spaces, st.SpaceOf("s-bbbb00000002"))
	}
	if _, err := f.run(t, fromCLI, "space.remove", map[string]string{"space": "Main", "to": "Main"}, command.Confirmed(true)); !errors.Is(err, command.ErrInvalidArgs) {
		t.Errorf("--to the space itself: %v", err)
	}
	res := f.must(t, fromCLI, "space.remove", map[string]string{"space": "Main", "archive": "true"}, command.Confirmed(true))
	var archived []string
	for _, r := range f.thread.Requests() {
		if a, ok := r.(commandtest.ArchiveThread); ok {
			archived = append(archived, a.ID)
		}
	}
	slices.Sort(archived)
	if !slices.Equal(archived, []string{"s-aaaa00000001", "s-bbbb00000002"}) || !strings.Contains(res.Message, "archived 2 threads") {
		t.Fatalf("archived %v (%q)", archived, res.Message)
	}
	// An empty space goes without a question; the last one stays.
	f.must(t, fromCLI, "space.remove", map[string]string{"space": "Code review"})
	if _, err := f.run(t, fromCLI, "space.remove", map[string]string{"space": "Quiet"}, command.Confirmed(true)); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("remove the last space: %v", err)
	}
}

// A removal Run would refuse is refused at once, unconfirmed, with Run's own error: the last
// space never asks "Remove the space (none)?" (from the palette, a chord or the CLI alike). One
// that can run, with tabs or threads, still asks.
func TestSpaceRemoveRefusesBeforeAsking(t *testing.T) {
	lastOnly := func() *core.State {
		st := seeded()
		st.Spaces = st.Spaces[:1]
		return st
	}
	tests := []struct {
		name  string
		state func() *core.State
		args  map[string]string
		check func(t *testing.T, err error)
	}{
		{"the last space", lastOnly, nil, func(t *testing.T, err error) {
			if connect.CodeOf(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), `"Main" is the last space`) {
				t.Errorf("want the last-space refusal naming Main, got %v", err)
			}
		}},
		{"--to the space itself", seeded, map[string]string{"space": "Two", "to": "Two"}, func(t *testing.T, err error) {
			if !errors.Is(err, command.ErrInvalidArgs) {
				t.Errorf("want an argument error, got %v", err)
			}
		}},
		{"--archive with --to", seeded, map[string]string{"space": "Two", "to": "Main", "archive": "true"}, func(t *testing.T, err error) {
			if !errors.Is(err, command.ErrInvalidArgs) {
				t.Errorf("want an argument error, got %v", err)
			}
		}},
		{"a space with tabs still asks", seeded, map[string]string{"space": "Two"}, func(t *testing.T, err error) {
			var ce *command.ConfirmError
			if !errors.As(err, &ce) || ce.Text() != "Remove the space “Two”?\nIts tab closes." {
				t.Errorf("want the question, got %v", err)
			}
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newLayoutFixture(t)
			f.store.Put(tt.state())
			_, err := f.run(t, fromCLI, "space.remove", tt.args)
			if err == nil {
				t.Fatal("space.remove ran without a question")
			}
			var ce *command.ConfirmError
			if errors.As(err, &ce) && strings.Contains(ce.Message, "(none)") {
				t.Fatalf("asked %q", ce.Message)
			}
			tt.check(t, err)
		})
	}
}

// layout.get prints the outline a model reads ids from; ids resolve from unique suffixes,
// and spaces by name.
func TestLayoutShowAndIDs(t *testing.T) {
	f := newLayoutFixture(t)
	f.thread.Others = []*v1.Thread{{Id: "s-aaaa00000001", Name: "Fix login"}}
	res := f.must(t, fromThread, "layout.get", nil)
	for _, want := range []string{
		"laid out in 1180x820",
		`space sp-main "Main" (current)`,
		"row s-root [0.60 0.40]",
		"pane p-left (focused)",
		`* t-a thread s-aaaa00000001 "Fix login"`,
		`* t-diff diff of s-aaaa00000001 "Fix login"`,
		`space sp-two "Two"`,
	} {
		if !strings.Contains(res.Message, want) {
			t.Errorf("layout.get lacks %q:\n%s", want, res.Message)
		}
	}
	if v, ok := res.JSON.(pageapi.Layout); !ok || len(v.Spaces) != 2 || v.Width != 1180 {
		t.Errorf("JSON %#v", res.JSON)
	}
	if res := f.must(t, fromCLI, "layout.get", map[string]string{"space": "two"}); strings.Contains(res.Message, "sp-main") {
		t.Errorf("--space two:\n%s", res.Message)
	}
	// "diff" is a unique suffix of t-diff; "-two" of p-two needs 4 characters.
	f.must(t, fromThread, "tab.move", map[string]string{"tab": "diff", "pane": "p-two"})
	if paneOfTab(f.state(), "t-diff") != "p-two" {
		t.Fatal("tab suffix did not resolve")
	}
	if _, err := f.run(t, fromThread, "tab.close", map[string]string{"tab": "zzzz"}); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("unknown suffix: %v", err)
	}
	if _, err := f.run(t, fromThread, "space.focus", map[string]string{"space": "Nowhere", "focus": "true"}); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("unknown space: %v", err)
	}
	// Only a thread's tabs, and the panes and spaces that have one.
	res = f.must(t, fromCLI, "layout.get", map[string]string{"thread": "s-aaaa00000001"})
	if m := res.Message; !strings.Contains(m, "t-a thread") || !strings.Contains(m, "t-diff diff") || strings.Contains(m, "t-prs") || strings.Contains(m, "t-proj") {
		t.Errorf("layout.get --thread:\n%s", m)
	}
	if res = f.must(t, fromCLI, "layout.get", map[string]string{"thread": "s-bbbb00000002"}); !strings.Contains(res.Message, "has no tab open") {
		t.Errorf("layout.get of a thread without a tab:\n%s", res.Message)
	}
}

// Without a layout store the verbs are registered and fail as unimplemented.
func TestLayoutWithoutAStore(t *testing.T) {
	reg := newRegistry()
	if err := command.RegisterLayout(reg, command.LayoutDeps{}); err != nil {
		t.Fatal(err)
	}
	if _, err := reg.Invoke(context.Background(), fromCLI, "layout.get", nil); connect.CodeOf(err) != connect.CodeUnimplemented {
		t.Errorf("layout.get: %v", err)
	}
}

// The composer and its drafts: New thread focuses the empty composer or opens one, the first
// text makes it a draft the space lists, and the row's verbs open and discard it.
func TestLayoutComposerDrafts(t *testing.T) {
	f := newLayoutFixture(t)
	res := f.must(t, fromApp, "composer.open", map[string]string{"project": "pj-1"})
	tab := res.LayoutTab
	if f.focus() != "sp-main/p-left/"+tab {
		t.Fatalf("composer.open: focus %s, tab %s", f.focus(), tab)
	}
	if again := f.must(t, fromApp, "composer.open", nil); again.LayoutTab != tab || again.JSON != (pageapi.NavigationResult{Existing: true, Focused: true}) {
		t.Fatalf("a second composer.open opened %s (%+v); want the empty composer %s", again.LayoutTab, again.JSON, tab)
	}
	res = f.must(t, fromApp, "composer.draft.start", map[string]string{"tab": tab, "id": "d-first0001", "label": "Fix"})
	if res.JSON.(pageapi.LayoutChange).DraftID != "d-first0001" {
		t.Fatalf("start: %#v", res.JSON)
	}
	// A suffix names the draft.
	f.must(t, fromApp, "composer.draft.label", map[string]string{"draft": "first0001", "label": "Fix the login"})
	if d := f.state().Space("sp-main").Drafts; len(d) != 1 || d[0].Label != "Fix the login" || d[0].Params["project"] != "pj-1" {
		t.Fatalf("drafts %+v", d)
	}
	f.must(t, fromApp, "tab.close", map[string]string{"tab": tab})
	f.must(t, fromApp, "composer.draft.open", map[string]string{"draft": "d-first0001"})
	if _, _, tb := f.state().FindTab(tab); tb != nil {
		t.Fatal("the closed draft's tab came back under its old id")
	}
	if got := f.focus(); !strings.HasPrefix(got, "sp-main/p-left/") {
		t.Fatalf("open: %s", got)
	}
	f.must(t, fromApp, "composer.draft.discard", map[string]string{"draft": "d-first0001"})
	if d := f.state().Space("sp-main").Drafts; len(d) != 0 {
		t.Fatalf("discard left %+v", d)
	}
	if _, err := f.run(t, fromApp, "composer.draft.clear", map[string]string{"draft": "d-first0001"}); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("clear a discarded draft: %v", err)
	}
}

// composer.open --text fills the empty composer in: the text waits in its params until a window
// makes it a draft, which keeps the target and drops the text. --no-project is the composer of
// no project; without a target the composer keeps the one it had.
func TestComposerOpenText(t *testing.T) {
	f := newLayoutFixture(t)
	params := func(tab string) map[string]string {
		_, _, tb := f.state().FindTab(tab)
		if tb == nil {
			t.Fatalf("no tab %s", tab)
		}
		return tb.Params
	}
	tab := f.must(t, fromApp, "composer.open", map[string]string{"project": "pj-1"}).LayoutTab
	res := f.must(t, fromCLI, "composer.open", map[string]string{"text": "Fix the login"})
	if got := res.LayoutTab; got != tab {
		t.Fatalf("the text went to %s, not the empty composer %s", got, tab)
	}
	if p := params(tab); p["project"] != "pj-1" || p[core.TextParam] != "Fix the login" || !strings.Contains(res.Message, "filled in") {
		t.Fatalf("params %v, message %q", p, res.Message)
	}
	f.must(t, fromApp, "composer.draft.start", map[string]string{"tab": tab, "id": "d-text00001", "label": "Fix the login"})
	if p := params(tab); p[core.TextParam] != "" || p["project"] != "pj-1" {
		t.Fatalf("a draft keeps no text param: %v", p)
	}
	if d := f.state().Space("sp-main").Drafts; len(d) != 1 || d[0].Params[core.TextParam] != "" {
		t.Fatalf("drafts %+v", d)
	}

	other := f.must(t, fromApp, "composer.open", map[string]string{"no-project": "true", "text": command.AskThemeText}).LayoutTab
	if p := params(other); len(p) != 1 || p[core.TextParam] != command.AskThemeText {
		t.Fatalf("no project: %v", p)
	}
	for _, args := range []map[string]string{
		{"no-project": "true", "project": "pj-1"},
		{"text": strings.Repeat("x", 16385)},
	} {
		if _, err := f.run(t, fromApp, "composer.open", args); !errors.Is(err, command.ErrInvalidArgs) {
			t.Errorf("%v: %v", args, err)
		}
	}
}

// workspaceList is a WorkspaceLister of fixed workspaces.
type workspaceList []*v1.Workspace

func (w workspaceList) List(context.Context) ([]*v1.Workspace, error) { return w, nil }

// projectList is a ProjectLister of fixed projects.
type projectList []*v1.Project

func (p projectList) List(context.Context) ([]*v1.Project, error) { return p, nil }

// composer.open names a project and a workspace as other verbs do, by id or name, keeps their
// ids (the composer reads its params as ids), and refuses one that does not exist.
func TestComposerOpenNames(t *testing.T) {
	reg, store := newRegistry(), layouttest.New(nil)
	ws := workspaceList{{Id: "ws-1", Name: "Login"}}
	projects := projectList{{Id: "pj-1", Name: "web"}}
	if err := command.RegisterLayout(reg, command.LayoutDeps{Layout: store, Thread: &commandtest.Thread{}, Projects: projects, Workspaces: ws}); err != nil {
		t.Fatal(err)
	}
	// As RegisterProject's: a ref it does not know passes, for the command to report.
	reg.SetRefResolver(command.ProjectID, func(_ context.Context, _, ref string) (string, error) {
		if ref == "web" {
			return "pj-1", nil
		}
		return ref, nil
	})
	store.Put(seeded())
	params := func(args map[string]string) map[string]string {
		t.Helper()
		res, err := reg.Invoke(context.Background(), fromApp, "composer.open", args)
		if err != nil {
			t.Fatalf("%v: %v", args, err)
		}
		_, _, tb := store.Snapshot().State.FindTab(res.LayoutTab)
		return tb.Params
	}
	if p := params(map[string]string{"project": "web"}); p["project"] != "pj-1" {
		t.Errorf("--project web: params %v", p)
	}
	if p := params(map[string]string{"workspace": "login"}); p["workspace"] != "ws-1" {
		t.Errorf("--workspace login: params %v", p)
	}
	if _, err := reg.Invoke(context.Background(), fromApp, "composer.open", map[string]string{"project": "nope"}); !errors.Is(err, command.ErrInvalidArgs) {
		t.Errorf("--project nope: %v, want an invalid argument", err)
	}
	if _, err := reg.Invoke(context.Background(), fromApp, "composer.open", map[string]string{"workspace": "nope"}); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("--workspace nope: %v, want not found", err)
	}
}

// tab.rename gives a terminal tab a name of its own and --auto (or an empty name) gives it back
// its automatic one. A thread's tab renames the thread. Other kinds take no name; the two flags
// together are refused; from inside a thread the tab must be named.
func TestTabRename(t *testing.T) {
	f := newLayoutFixture(t)
	if _, err := f.store.Apply(context.Background(), &core.AddTab{Pane: "p-right", Tab: &core.Tab{ID: "t-term", Kind: "terminal", Thread: "s-aaaa00000001",
		Params: map[string]string{core.TerminalParam: "t-1"}}, Focus: true}, layoutApply()); err != nil {
		t.Fatal(err)
	}
	name := func() string {
		_, _, tb := f.state().FindTab("t-term")
		return tb.Name
	}
	f.must(t, fromApp, "tab.rename", map[string]string{"name": "  dev server "})
	if got := name(); got != "dev server" {
		t.Fatalf("name %q", got)
	}
	f.must(t, fromCLI, "tab.rename", map[string]string{"tab": "t-term", "auto": "true"})
	if got := name(); got != "" {
		t.Fatalf("after --auto: %q", got)
	}
	f.must(t, fromThread, "tab.rename", map[string]string{"tab": "t-term", "name": "logs"})
	f.must(t, fromCLI, "tab.rename", map[string]string{"tab": "t-term"})
	if got := name(); got != "" {
		t.Fatalf("after an empty name: %q", got)
	}
	for _, tc := range []struct {
		name string
		uctx command.Context
		args map[string]string
		code connect.Code
		is   error
	}{
		{"a diff's tab", fromCLI, map[string]string{"tab": "t-diff", "name": "x"}, connect.CodeFailedPrecondition, nil},
		{"a thread's tab with no name", fromCLI, map[string]string{"tab": "t-a"}, 0, command.ErrInvalidArgs},
		{"both flags", fromCLI, map[string]string{"tab": "t-term", "name": "x", "auto": "true"}, 0, command.ErrInvalidArgs},
		{"from a thread, no tab", fromThread, map[string]string{"name": "x"}, 0, command.ErrInvalidArgs},
		{"no such tab", fromCLI, map[string]string{"tab": "t-zzz", "name": "x"}, connect.CodeNotFound, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := f.run(t, tc.uctx, "tab.rename", tc.args)
			switch {
			case tc.is != nil && !errors.Is(err, tc.is):
				t.Errorf("err = %v, want %v", err, tc.is)
			case tc.is == nil && connect.CodeOf(err) != tc.code:
				t.Errorf("err = %v, want %v", err, tc.code)
			}
		})
	}
}

// A thread's tab is the thread: tab.rename renames it and with --auto (cmd+shift+r) has its
// name generated again; on a terminal's tab --auto drops the manual name. The layout does not
// change for a thread.
func TestTabRenameThreadAndAutoName(t *testing.T) {
	f := newLayoutFixture(t)
	if _, err := f.store.Apply(context.Background(), &core.AddTab{Pane: "p-right", Tab: &core.Tab{ID: "t-term", Kind: "terminal", Thread: "s-aaaa00000001",
		Params: map[string]string{core.TerminalParam: "t-1"}, Name: "logs"}}, layoutApply()); err != nil {
		t.Fatal(err)
	}
	rev := f.store.Snapshot().Rev
	if res := f.must(t, fromCLI, "tab.rename", map[string]string{"tab": "t-a", "name": "Fix login"}); res.Message != `renamed thread "Fix login"` && !strings.Contains(res.Message, "Fix login") {
		t.Errorf("message %q", res.Message)
	}
	if res := f.must(t, fromApp, "tab.rename", map[string]string{"auto": "true", "tab": "t-a"}); !strings.Contains(res.Message, commandtest.RegeneratedName) {
		t.Errorf("message %q", res.Message)
	}
	if got := f.store.Snapshot().Rev; got != rev {
		t.Errorf("a thread's rename changed the layout: rev %d -> %d", rev, got)
	}
	var kinds []string
	for _, r := range f.thread.Requests() {
		kinds = append(kinds, fmt.Sprintf("%T", r))
	}
	if want := []string{"commandtest.RenameThread", "commandtest.RegenerateName"}; !slices.Equal(kinds, want) {
		t.Errorf("thread calls %v, want %v", kinds, want)
	}
	f.must(t, fromCLI, "tab.rename", map[string]string{"auto": "true", "tab": "t-term"})
	if _, _, tb := f.state().FindTab("t-term"); tb.Name != "" {
		t.Errorf("terminal tab name after --auto: %q", tb.Name)
	}
	if _, err := f.run(t, fromThread, "tab.rename", map[string]string{"auto": "true"}); !errors.Is(err, command.ErrInvalidArgs) {
		t.Errorf("from a thread with no tab: %v", err)
	}
}
