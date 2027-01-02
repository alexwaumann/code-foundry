package layout

import (
	"encoding/json"
	"fmt"
	"sort"

	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// SpaceMove is a thread's move to another space, as the undo of thread.space.move records it
// (internal/store/undo): the space it lived in, and the one the move left it in. The tabs that
// went with it are the layout's to place again, as a move places them.
type SpaceMove struct {
	Thread string `json:"thread"`
	From   string `json:"from"`
	To     string `json:"to"`
}

// SpaceMoves are the parts of the commit from prev to next that moved threads to other spaces,
// one for each, by the thread's id (ApplyOptions.Parts).
func SpaceMoves(prev, next *core.State) []undo.Part {
	ids := map[string]bool{}
	for id := range prev.Threads {
		ids[id] = true
	}
	for id := range next.Threads {
		ids[id] = true
	}
	var moved []string
	for id := range ids {
		if prev.SpaceOf(id) != next.SpaceOf(id) {
			moved = append(moved, id)
		}
	}
	sort.Strings(moved)
	parts := make([]undo.Part, 0, len(moved))
	for _, id := range moved {
		data, _ := json.Marshal(SpaceMove{Thread: id, From: prev.SpaceOf(id), To: next.SpaceOf(id)}) // strings alone
		parts = append(parts, undo.Part{ID: id, Data: data})
	}
	return parts
}

// ParseSpaceMove is the SpaceMove of an undo's part.
func ParseSpaceMove(p undo.Part) (SpaceMove, error) {
	var c SpaceMove
	if err := json.Unmarshal(p.Data, &c); err != nil {
		return SpaceMove{}, fmt.Errorf("layout: the part %s of an undo: %w", p.ID, err)
	}
	return c, nil
}

// StandsIn is how c's thread stands in st, beside the move: in the space the move left it in,
// back where it was, in another since, or without the space to go back to.
func (c SpaceMove) StandsIn(st *core.State) (undo.Where, string) {
	now := st.SpaceOf(c.Thread)
	switch {
	case now == c.From:
		return undo.AsBefore, ""
	case st.Space(c.From) == nil:
		return undo.Gone, "the space it was in was removed since"
	case now == c.To:
		return undo.AsLeft, ""
	}
	name := now
	if sp := st.Space(now); sp != nil && sp.Name != "" {
		name = sp.Name
	}
	return undo.Moved, "it is in space " + name + " since"
}

// Refuse is ApplyOptions.Stands for the way back of c: the op runs only while c's thread is in
// the space the move left it in.
func (c SpaceMove) Refuse(st *core.State) error {
	if w, why := c.StandsIn(st); w != undo.AsLeft {
		if why == "" {
			why = "it is back in that space already"
		}
		return fmt.Errorf("%w: %s", undo.ErrMoved, why)
	}
	return nil
}
