package command_test

import (
	"context"
	"reflect"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
)

// other is a thread other than self, whose tab the user is on in the where tests.
const other = "s-bbbbbbbbbbb2"

// whereFixture is every command over richThread (named self) with layout st, a window open,
// and the first-load import run (imported) or not.
func whereFixture(t *testing.T, st *core.State, imported bool) (*command.Registry, *layouttest.Fake) {
	t.Helper()
	th := richThread()
	th.Id = self
	th.CheckoutPaths = []*v1.ThreadCheckoutPath{{ProjectId: "r1", Path: "/wt"}}
	store := layouttest.New(nil)
	store.Put(st)
	if imported {
		store.MarkImported()
	}
	reg, _ := panelRegistryWith(t, &commandtest.Thread{Current: th}, panelDeps{
		windows: 1,
		files:   &commandtest.Files{Files: []string{"/wt/a.go"}},
		layout:  store,
	})
	return reg, store
}

// oneSpace is space sp-main with pane p-main holding tabs, the first active and focused.
func oneSpace(tabs ...*core.Tab) *core.State {
	return &core.State{
		V: core.Version, CurrentSpace: "sp-main", DefaultSpace: "sp-main",
		Spaces: []*core.Space{{ID: "sp-main", Name: "Main", Focus: "p-main", MRU: []string{tabs[0].ID},
			Root: &core.Node{T: core.NodePane, ID: "p-main", Active: tabs[0].ID, Tabs: tabs}}},
	}
}

func threadTab(id, thread string) *core.Tab {
	return &core.Tab{ID: id, Kind: "thread", Thread: thread, Key: "thread:" + thread}
}

func fileTab(id, thread string) *core.Tab {
	return &core.Tab{ID: id, Kind: "file", Thread: thread, Key: "file:/wt/a.go", Params: map[string]string{"path": "/wt/a.go"}}
}

// The user's item verb, from a shell, for a thread whose own tab is open in no space: the tab goes to the focused
// pane of the thread's space (as the user's Open ▸ does), or by smart placement to a pane holding
// tabs of its kind, and the message says so instead of
// "beside the thread". Before any window has loaded the layout, the first load takes it into
// the thread's remembered set: the message says that, and the import does it.
func TestViewOpenForAThreadWhoseTabIsNotOpen(t *testing.T) {
	inOther := oneSpace(threadTab("t-o", other))
	inOther.Spaces = append(inOther.Spaces, &core.Space{ID: "sp-two", Name: "Two"})
	inOther.Threads = map[string]*core.ThreadState{self: {Space: "sp-two"}}
	withFiles := oneSpace(threadTab("t-o", other))
	files := &core.Node{T: core.NodePane, ID: "p-two", Active: "t-b", Tabs: []*core.Tab{
		{ID: "t-b", Kind: "file", Thread: other, Key: "file:/wt/b.go", Params: map[string]string{"path": "/wt/b.go"}}}}
	withFiles.Spaces[0].Root = &core.Node{T: core.NodeSplit, ID: "s-1", Dir: core.Row, Sizes: []float64{0.5, 0.5},
		Kids: []*core.Node{withFiles.Spaces[0].Root, files}}
	tests := []struct {
		name     string
		st       *core.State
		imported bool
		want     string
		rule     string
		json     command.PanelResult
	}{
		{
			name: "the user on another thread's tab", st: oneSpace(threadTab("t-o", other)), imported: true,
			want: "thread " + self + "'s tab is not open, so tab t-n1 opened in pane p-main, the focused pane of its space, behind the tab shown there; windows=1",
			rule: "focused", json: command.PanelResult{Windows: 1, Thread: self, TabThread: self, Tab: "t-n1", Pane: "p-main", Space: "sp-main", ThreadNotOpen: true, Behind: true},
		},
		{
			name: "smart placement: it joins the open files", st: withFiles, imported: true,
			want: "thread " + self + "'s tab is not open, so tab t-n1 opened in pane p-two, with the open tabs of its kind; windows=1",
			rule: "kind-any", json: command.PanelResult{Windows: 1, Thread: self, TabThread: self, Tab: "t-n1", Pane: "p-two", Space: "sp-main", ThreadNotOpen: true},
		},
		{
			name: "the thread lives in a space the user is not in", st: inOther, imported: true,
			want: "thread " + self + "'s tab is not open, so tab t-n1 opened in pane p-n1, the focused pane of its space (sp-two, not the space the user is in); windows=1",
			rule: "focused", json: command.PanelResult{Windows: 1, Thread: self, TabThread: self, Tab: "t-n1", Pane: "p-n1", Space: "sp-two", ThreadNotOpen: true, OtherSpace: true},
		},
		{
			name: "no window has loaded the layout: it joins the thread's set", st: core.NewState("sp-main", "Main"),
			want: "thread " + self + "'s tab is not open, and no app window has loaded the layout yet: tab t-n1 joins the thread's set of tabs when one does, " +
				"and shows beside the thread when the thread is opened; windows=1",
			rule: "focused", json: command.PanelResult{Windows: 1, Thread: self, TabThread: self, Tab: "t-n1", Pane: "p-n1", Space: "sp-main", ThreadNotOpen: true, JoinsSet: true},
		},
		{
			name: "no window has loaded the layout, but a thread's tab arranges the space: it stays", st: oneSpace(threadTab("t-o", other)),
			want: "thread " + self + "'s tab is not open, so tab t-n1 opened in pane p-main, the focused pane of its space, behind the tab shown there; windows=1",
			rule: "focused", json: command.PanelResult{Windows: 1, Thread: self, TabThread: self, Tab: "t-n1", Pane: "p-main", Space: "sp-main", ThreadNotOpen: true, Behind: true},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, store := whereFixture(t, tt.st, tt.imported)
			res, err := reg.Invoke(context.Background(), command.Context{Origin: command.OriginCLI}, "view.open.file",
				map[string]string{"path": "/wt/a.go", "thread": self, "focus": "false"})
			if err != nil {
				t.Fatal(err)
			}
			if res.Message != tt.want {
				t.Errorf("message = %q\nwant      %q", res.Message, tt.want)
			}
			if got := res.JSON.(command.PanelResult); got != command.PanelWithRule(tt.json, tt.rule) {
				t.Errorf("JSON = %+v (rule %q)\nwant   %+v (rule %q)", got, command.PanelRule(got), tt.json, tt.rule)
			}
			if !tt.json.JoinsSet {
				return
			}
			// What the message promised: the first load takes it into the thread's set.
			if _, err := store.ImportLegacy(context.Background(), core.LegacyInput{Threads: []core.LegacyThread{{ID: self}}}, layoutstore.ApplyOptions{}); err != nil {
				t.Fatal(err)
			}
			st := store.Snapshot().State
			if _, _, tb := st.FindTab("t-n1"); tb != nil {
				t.Errorf("tab t-n1 still open after the import")
			}
			if ts := st.Threads[self]; ts == nil || ts.Remembered == nil || len(ts.Remembered.Tabs) != 1 || ts.Remembered.Tabs[0].Tab.Kind != "file" {
				t.Errorf("thread %s remembers %+v, want the file tab", self, ts)
			}
		})
	}
}

// A thread's own item verb while the user is on another thread: nothing in the window changes, and
// the thread hears what it always does. The tab is there when the user goes to the thread, in
// front with what the newest call asked for. Closed by the thread meanwhile, it never shows.
func TestViewOpenWhileTheThreadIsNotOnScreen(t *testing.T) {
	ctx := context.Background()
	reg, store := whereFixture(t, oneSpace(threadTab("t-o", other), threadTab("t-a", self)), true)
	window := func() []*core.Space { return store.Snapshot().State.Spaces }
	before := window()
	run := func(verb string, args map[string]string) command.Result {
		t.Helper()
		res, err := reg.Invoke(ctx, selfCLI, verb, args)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	for _, want := range []string{
		"opened tab t-n1 beside thread " + self + "; windows=1",
		"thread " + self + "'s tab t-n1 is already open (nothing new opened); windows=1",
	} {
		if got := run("view.open.file", map[string]string{"path": "/wt/a.go"}).Message; got != want {
			t.Errorf("message = %q\nwant      %q", got, want)
		}
	}
	run("view.open.mcp", nil)
	run("tab.keep", map[string]string{"tab": "t-n2"})
	run("tab.close", map[string]string{"tab": "t-n2"})
	if !reflect.DeepEqual(window(), before) {
		t.Fatalf("the window changed: %+v", window()[0].Root)
	}
	if _, err := store.Apply(ctx, &core.FocusTab{Tab: "t-a"}, layoutstore.ApplyOptions{}); err != nil {
		t.Fatal(err)
	}
	st := store.Snapshot().State
	_, p, tb := st.FindTab("t-n1")
	if tb == nil || p.Active != "t-n1" || p.ID == "p-main" || st.Spaces[0].Focus != "p-main" {
		t.Errorf("the file is not beside its thread: %+v", st.Spaces[0].Root)
	}
	if _, _, tb := st.FindTab("t-n2"); tb != nil || len(st.Threads) != 0 {
		t.Errorf("left over: tab %+v, threads %+v", tb, st.Threads)
	}
}

// "Already open" names the thread whose tab it is: a file is one per path, so the open tab may
// be another thread's, or of no thread.
func TestViewOpenAlreadyOpenNamesItsThread(t *testing.T) {
	tests := []struct {
		name  string
		owner string
		want  string
	}{
		{name: "another thread's", owner: other, want: "thread " + other + "'s tab t-f is already open in pane p-main (nothing new opened); windows=1"},
		{name: "the asker's", owner: self, want: "thread " + self + "'s tab t-f is already open in pane p-main (nothing new opened); windows=1"},
		{name: "of no thread", owner: "", want: "tab t-f (of no thread) is already open in pane p-main (nothing new opened); windows=1"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, _ := whereFixture(t, oneSpace(threadTab("t-a", self), fileTab("t-f", tt.owner)), true)
			res, err := reg.Invoke(context.Background(), selfCLI, "view.open.file", map[string]string{"path": "/wt/a.go"})
			if err != nil {
				t.Fatal(err)
			}
			if res.Message != tt.want {
				t.Errorf("message = %q\nwant      %q", res.Message, tt.want)
			}
			if out := res.JSON.(command.PanelResult); !out.Existing || out.TabThread != tt.owner || out.Thread != self || out.ThreadNotOpen {
				t.Errorf("JSON = %+v, want existing, tab_thread %q", out, tt.owner)
			}
		})
	}
}
