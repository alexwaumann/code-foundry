package layout

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
)

// A stored reopen history is read back as it was; one written by hand or by a newer build
// keeps only what can be reopened, at most MaxClosed entries.
func TestReopenHistoryStoredAndSanitised(t *testing.T) {
	sp := &Space{ID: "sp-a", Name: "Main", Closed: []*Closed{
		{Pane: "p-a", Whole: true, Tabs: []*Tab{{ID: "t-f", Kind: "file", Params: map[string]string{"path": "/x"}}}, Active: "t-f",
			Beside: &Beside{Neighbours: []string{"p-b"}, Edge: Left, Frac: 0.3}},
	}}
	doc, err := EncodeSpaceDoc(sp)
	if err != nil {
		t.Fatal(err)
	}
	back, err := DecodeSpaceDoc("sp-a", "Main", doc)
	if err != nil || !reflect.DeepEqual(back.Closed, sp.Closed) {
		t.Fatalf("round trip %+v (%v)", back.Closed, err)
	}

	var many []*Closed
	for i := range MaxClosed + 3 {
		many = append(many, &Closed{Pane: "p-z", Tabs: []*Tab{{ID: fmt.Sprintf("t-%d", i), Kind: "prs"}}})
	}
	many = append([]*Closed{nil, {Pane: "p-y", Tabs: []*Tab{nil, {ID: "t-new", Kind: "newer.kind"}}}}, many...)
	st := &State{V: Version, Spaces: []*Space{{ID: "sp-a", Name: "Main", Closed: many}}, CurrentSpace: "sp-a", DefaultSpace: "sp-a"}
	if repairs := Sanitize(st, &SeqIDs{}); len(repairs) == 0 {
		t.Error("no repair noted")
	}
	h := st.Spaces[0].Closed
	if len(h) != MaxClosed || h[0].Tabs[0].ID != "t-0" {
		t.Errorf("history kept %d entries, first %v", len(h), h[0].Tabs[0])
	}
	if err := Check(st); err != nil {
		t.Error(err)
	}
}

// Entries come back newest first, and one names the pane another brings back: a tab closed
// from a pane, then that pane closed, reopen as the pane (with its other tab) and then the
// tab into it at its old place.
func TestReopenInTurn(t *testing.T) {
	file := func(id, path string) *Tab { return &Tab{ID: id, Kind: "file", Params: map[string]string{"path": path}} }
	st := &State{V: Version, CurrentSpace: "sp-a", DefaultSpace: "sp-a", Spaces: []*Space{{
		ID: "sp-a", Name: "Main", Focus: "p-b",
		Root: &Node{T: NodeSplit, ID: "s-r", Dir: Row, Sizes: []float64{0.6, 0.4}, Kids: []*Node{
			{T: NodePane, ID: "p-a", Tabs: []*Tab{{ID: "t-a", Kind: "prs"}}, Active: "t-a"},
			{T: NodePane, ID: "p-b", Tabs: []*Tab{file("t-f", "/x"), file("t-g", "/y")}, Active: "t-f"},
		}},
	}}}
	if repairs := Sanitize(st, &SeqIDs{}); len(repairs) > 0 {
		t.Fatal(repairs)
	}
	ids := &SeqIDs{}
	run := func(op Op) Result {
		t.Helper()
		next, res, err := Apply(st, op, ids)
		if err != nil {
			t.Fatal(err)
		}
		st = next
		return res
	}
	run(&CloseTab{Tab: "t-f", Record: true})
	run(&ClosePane{Pane: "p-b", Record: true})
	if got := PaneIDs(st.Spaces[0].Root); !reflect.DeepEqual(got, []string{"p-a"}) {
		t.Fatalf("panes %v", got)
	}
	if res := run(&ReopenClosed{}); res.Pane != "p-b" || res.Tab != "t-g" {
		t.Fatalf("first reopen %+v", res)
	}
	if res := run(&ReopenClosed{}); res.Pane != "p-b" || res.Tab != "t-f" {
		t.Fatalf("second reopen %+v", res)
	}
	_, p := st.FindPane("p-b")
	if p.Tabs[0].ID != "t-f" || p.Tabs[1].ID != "t-g" || st.Spaces[0].Root.Sizes[1] < 0.39 || st.Spaces[0].Root.Sizes[1] > 0.41 {
		t.Errorf("pane %+v, sizes %v", p.Tabs, st.Spaces[0].Root.Sizes)
	}
	if res := run(&ReopenClosed{}); res.Tab != "" || st.Spaces[0].Closed != nil {
		t.Errorf("nothing left: %+v, history %v", res, st.Spaces[0].Closed)
	}
}

// Close others over more tabs than the history keeps entries, a thread's tab among them with
// a linked tab in another pane, comes back with one reopen: every tab in its old order around
// the tab that stayed, the thread's linked tab with it, the old active tab focused. (A thread's
// tab comes back as its thread opens, under a new id.)
func TestReopenCloseOthers(t *testing.T) {
	file := func(id, path string) *Tab { return &Tab{ID: id, Kind: "file", Params: map[string]string{"path": path}} }
	tabs := []*Tab{{ID: "t-a", Kind: "thread", Thread: "th-a"}}
	for i := range MaxClosed + 10 {
		tabs = append(tabs, file(fmt.Sprintf("t-%d", i), fmt.Sprintf("/f%d", i)))
	}
	st := &State{V: Version, CurrentSpace: "sp-a", DefaultSpace: "sp-a", Spaces: []*Space{{
		ID: "sp-a", Name: "Main", Focus: "p-a",
		Root: &Node{T: NodeSplit, ID: "s-r", Dir: Row, Sizes: []float64{0.6, 0.4}, Kids: []*Node{
			{T: NodePane, ID: "p-a", Tabs: tabs, Active: "t-20"},
			{T: NodePane, ID: "p-b", Tabs: []*Tab{{ID: "t-d", Kind: "file", Thread: "th-a", Params: map[string]string{"path": "/d"}}}, Active: "t-d"},
		}},
	}}}
	if repairs := Sanitize(st, &SeqIDs{}); len(repairs) > 0 {
		t.Fatal(repairs)
	}
	order := func(p *Node) []string {
		var out []string
		for _, tb := range p.Tabs {
			out = append(out, tb.ID+tb.Thread)
		}
		return out
	}
	_, p := st.FindPane("p-a")
	want := order(p)
	want[0] = "th-a"
	ids := &SeqIDs{}
	run := func(op Op) Result {
		t.Helper()
		next, res, err := Apply(st, op, ids)
		if err != nil {
			t.Fatal(err)
		}
		st = next
		return res
	}
	res := run(&CloseOtherTabs{Tab: "t-5", Record: true})
	if len(res.Closed) != MaxClosed+10 || len(res.Kept) != 1 || len(st.Spaces[0].Closed) != 1 {
		t.Fatalf("closed %d, kept %d, history %d entries", len(res.Closed), len(res.Kept), len(st.Spaces[0].Closed))
	}
	if res := run(&ReopenClosed{}); res.Pane != "p-a" || res.Tab != "t-20" {
		t.Fatalf("reopen %+v", res)
	}
	_, p = st.FindPane("p-a")
	got := order(p)
	got[0] = strings.TrimPrefix(got[0], p.Tabs[0].ID)
	if !reflect.DeepEqual(got, want) {
		t.Errorf("pane %v, want %v", got, want)
	}
	if _, _, d := st.FindTab("t-d"); d == nil {
		t.Error("the thread's linked tab did not come back")
	}
	if st.Spaces[0].Closed != nil {
		t.Errorf("history left %v", st.Spaces[0].Closed)
	}
}

func TestReopenTerminalDropsCompanionLink(t *testing.T) {
	st := NewState("sp-a", "Main")
	ids := &SeqIDs{}
	run := func(op Op) Result {
		t.Helper()
		next, res, err := Apply(st, op, ids)
		if err != nil {
			t.Fatal(err)
		}
		st = next
		return res
	}
	open := run(&OpenSurface{Tab: &Tab{Kind: "terminal", Params: map[string]string{TerminalParam: "term-a", CompanionParam: "task", CompanionPluginParam: "Pulse"}}, Focus: true})
	run(&CloseTab{Tab: open.Tab, Record: true})
	undo := run(&ReopenClosed{})
	_, _, tb := st.FindTab(undo.Tab)
	if tb == nil || tb.Params[CompanionParam] != "" || tb.Params[CompanionPluginParam] != "" || len(undo.Fresh) != 1 {
		t.Fatalf("undo must start an independent shell: %+v, %+v", tb, undo)
	}
}
