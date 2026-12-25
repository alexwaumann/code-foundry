package layout

import "testing"

// TestOpenSurfacePlaced holds open_surface's index and edge to where move_tab would put the tab,
// in one change, with the focus left where it was unless the op takes it.
func TestOpenSurfacePlaced(t *testing.T) {
	fresh := func(t *testing.T) (func() *State, func(Op) (Result, error)) {
		st := NewState("sp-a", "Main")
		ids := &SeqIDs{}
		run := func(op Op) (Result, error) {
			next, res, err := Apply(st, op, ids)
			if err == nil {
				st = next
			}
			return res, err
		}
		for _, f := range []string{"/a.md", "/b.md"} {
			if _, err := run(&OpenSurface{Tab: &Tab{Kind: "file", Params: map[string]string{"path": f}}, Focus: true}); err != nil {
				t.Fatal(err)
			}
		}
		return func() *State { return st }, run
	}
	file := func(p string) *Tab { return &Tab{Kind: "file", Params: map[string]string{"path": p}} }
	two := 2
	zero := 0

	t.Run("index", func(t *testing.T) {
		now, run := fresh(t)
		pane := now().Spaces[0].Focus
		res, err := run(&OpenSurface{Tab: file("/c.md"), Pane: pane, Index: &zero})
		if err != nil {
			t.Fatal(err)
		}
		_, p := now().FindPane(pane)
		if p.Tabs[0].ID != res.Tab || p.Active == res.Tab {
			t.Fatalf("want the tab first, behind the active one: %+v", p)
		}
	})
	t.Run("edge", func(t *testing.T) {
		now, run := fresh(t)
		pane := now().Spaces[0].Focus
		res, err := run(&OpenSurface{Tab: file("/c.md"), Pane: pane, Edge: Bottom})
		if err != nil {
			t.Fatal(err)
		}
		if res.Pane == pane || len(Panes(now().Spaces[0].Root)) != 2 {
			t.Fatalf("want a new pane below: %+v", res)
		}
		if now().Spaces[0].Focus != pane {
			t.Fatalf("the focus moved without focus: %s", now().Spaces[0].Focus)
		}
	})
	t.Run("outer with focus", func(t *testing.T) {
		now, run := fresh(t)
		res, err := run(&OpenSurface{Tab: file("/c.md"), Edge: Left, Frac: 0.3, Focus: true})
		if err != nil {
			t.Fatal(err)
		}
		if now().Spaces[0].Focus != res.Pane {
			t.Fatalf("want the focus in the new pane: %+v", res)
		}
	})
	t.Run("refused", func(t *testing.T) {
		_, run := fresh(t)
		if _, err := run(&OpenSurface{Tab: file("/c.md"), Index: &two}); err == nil {
			t.Fatal("an index without a pane was taken")
		}
	})
}
