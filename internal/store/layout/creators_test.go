package layout

import (
	"testing"

	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	core "github.com/alexwaumann/code-foundry/internal/layout"
)

// Options.Creators is read at every op: a child's diff closes with its lead once the map names
// the lead, and stays while it does not (docs/notes/linked-tabs-ownership.md).
func TestCreatorsReadAtEveryOp(t *testing.T) {
	for _, tt := range []struct {
		name     string
		creators map[string]string
		kept     int
	}{{"a child of the lead", map[string]string{"kid": "lead"}, 1}, {"no creator", nil, 0}} {
		t.Run(tt.name, func(t *testing.T) {
			m := openMode(t, Options{DB: dbtest.Open(t), Creators: func() map[string]string { return tt.creators }})
			apply(t, m, &core.OpenThread{Thread: "lead", Focus: true})
			apply(t, m, &core.OpenSurface{Tab: &core.Tab{Kind: "diff", Thread: "kid", Params: map[string]string{"project": "pj", "worktree": "w"}}})
			c := apply(t, m, &core.CloseThread{Thread: "lead"})
			if got := len(c.Result.Kept); got != tt.kept {
				t.Errorf("kept %d tabs, want %d", got, tt.kept)
			}
		})
	}
}
