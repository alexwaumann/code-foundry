package command_test

import (
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// composer.open takes the whole place that thread.open takes, and files: staged as their caller
// may read them, and in the tab's params for the window, which fills the draft with them.
func TestComposerOpenPlace(t *testing.T) {
	fromApp := command.Context{Window: true, ActiveView: "thread"}
	tests := []struct {
		name string
		args map[string]string
		// pane is the composer's pane ("new" for one that was not there), index its place in
		// the strip, and beside the pane it goes beside on side.
		pane, beside string
		side         string
		index        int
		params       map[string]string
		refuse       string
	}{
		{name: "into a pane's strip at an index", args: map[string]string{"pane": "p-right", "index": "0"}, pane: "p-right", index: 0},
		{name: "on the outer left edge", args: map[string]string{"outer": "left"}, pane: "new", side: "outer-left"},
		{name: "below a tab's pane", args: map[string]string{"beside": "t-diff", "edge": "bottom"}, pane: "new", beside: "p-right", side: "bottom"},
		{name: "beside a pane at a size", args: map[string]string{"beside": "p-left", "size": "0.3"}, pane: "new", beside: "p-left", side: "right"},
		{name: "filled in with text and files", args: map[string]string{"text": "Look at these", "attachments": "/tmp/a.png\n/Users/me/b.pdf"},
			pane: "p-left", index: 1, params: map[string]string{
				"text":        "Look at these",
				"attachments": `[{"path":"/staged/tmp/a.png","name":"a.png"},{"path":"/staged/Users/me/b.pdf","name":"b.pdf"}]`,
			}},
		{name: "--index without --pane", args: map[string]string{"index": "1"}, refuse: "--index goes with --pane"},
		{name: "--edge without --beside", args: map[string]string{"edge": "left"}, refuse: "--edge goes with --beside"},
		{name: "--size without a new pane", args: map[string]string{"pane": "p-left", "size": "0.3"}, refuse: "--size is that of a new pane"},
		{name: "left of a thread's pane", args: map[string]string{"beside": "s-aaaa00000001", "edge": "left"}, pane: "new", beside: "p-left", side: "left"},
		{name: "beside a thread whose tab is not open", args: map[string]string{"beside": "s-cccccccccccc", "edge": "left"}, refuse: "nor a thread whose tab is open"},
		{name: "too many files", args: map[string]string{"attachments": strings.Repeat("/tmp/a.png\n", 10) + "/tmp/b.png"}, refuse: "more than 10"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newLayoutFixture(t).wide(t)
			before := core.PaneIDs(f.state().Space("sp-main").Root)
			res, err := f.run(t, fromApp, "composer.open", tt.args)
			if tt.refuse != "" {
				if err == nil || !strings.Contains(err.Error(), tt.refuse) {
					t.Fatalf("err %v, want %q in it", err, tt.refuse)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if r := res.JSON.(pageapi.NavigationResult); r.Existing || !r.Focused {
				t.Errorf("result %+v, want a new tab that has the focus", r)
			}
			sp := f.state().Space("sp-main")
			_, p, tb := f.state().FindTab(res.LayoutTab)
			if tb == nil || tb.Kind != "compose" {
				t.Fatalf("tab %s is %+v, want a composer", res.LayoutTab, tb)
			}
			switch {
			case tt.pane == "new" && slices.Contains(before, p.ID):
				t.Fatalf("the composer is in pane %s, which was there before; want a new pane", p.ID)
			case tt.pane != "new" && (p.ID != tt.pane || p.TabIndex(tb.ID) != tt.index):
				t.Fatalf("the composer is at %d in %s, want %d in %s", p.TabIndex(tb.ID), p.ID, tt.index, tt.pane)
			}
			if tt.side != "" {
				if got := sideOf(sp.Root, p.ID, tt.beside); got != tt.side {
					t.Errorf("the composer's pane is %q, want %q", got, tt.side)
				}
			}
			for k, v := range tt.params {
				if tb.Params[k] != v {
					t.Errorf("param %s = %q, want %q", k, tb.Params[k], v)
				}
			}
		})
	}
}

// sideOf says where pane is: "outer-left" when it is the first of the whole area's row, else the
// side of anchor that it is on, in the split they share.
func sideOf(root *core.Node, pane, anchor string) string {
	if root.T == core.NodeSplit && root.Dir == core.Row && len(root.Kids) > 0 && root.Kids[0].ID == pane && anchor == "" {
		return "outer-left"
	}
	var walk func(n *core.Node) string
	walk = func(n *core.Node) string {
		if n.T != core.NodeSplit {
			return ""
		}
		at, of := -1, -1
		for i, k := range n.Kids {
			switch k.ID {
			case pane:
				at = i
			case anchor:
				of = i
			}
		}
		if at >= 0 && of >= 0 {
			switch {
			case n.Dir == core.Row && at > of:
				return "right"
			case n.Dir == core.Row:
				return "left"
			case at > of:
				return "bottom"
			default:
				return "top"
			}
		}
		for _, k := range n.Kids {
			if s := walk(k); s != "" {
				return s
			}
		}
		return ""
	}
	return walk(root)
}
