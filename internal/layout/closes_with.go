package layout

import "fmt"

// "Closes with thread", one switch per linked tab (docs/notes/shell-model.md, "Linked
// surfaces"; docs/notes/tab-closes-with-thread.md). On (the default): the tab closes and comes
// back with its owners (owners.go). Off (Tab.Stays): it stays where it is when they close; it
// is still linked. open_surface sets the starting value (OpenSurface.User).

func init() {
	register("set_closes_with_thread", func() Op { return &SetClosesWithThread{} })
}

// SetClosesWithThread turns "Closes with thread" on or off for linked tab Tab. A thread's own
// tab and an unlinked tab have no such switch: refused.
type SetClosesWithThread struct {
	Tab string `json:"tab"`
	On  bool   `json:"on"`
}

// OpName implements Op.
func (*SetClosesWithThread) OpName() string { return "set_closes_with_thread" }

func (o *SetClosesWithThread) apply(t *tx) (Result, error) {
	sp, p, tb, err := t.tab(o.Tab)
	if err != nil {
		return Result{}, err
	}
	if !tb.IsLinked() {
		return Result{}, fmt.Errorf("tab %s is not linked to a thread: %w", tb.ID, ErrInvalidArgument)
	}
	tb.Stays = !o.On
	return Result{Space: sp.ID, Pane: p.ID, Tab: tb.ID}, nil
}
