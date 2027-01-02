package daemon

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// pathSource is a holdSource whose parts with the id prefix hold the path their data names.
func pathSource(prefix, what string) holdSource {
	return holdSource{What: what, Look: func() func(undo.Part) []string {
		return func(p undo.Part) []string {
			if !strings.HasPrefix(p.ID, prefix) {
				return nil
			}
			var path string
			if err := json.Unmarshal(p.Data, &path); err != nil {
				return nil
			}
			return []string{path}
		}
	}}
}

// The holds are by the undo that holds them, from every source; a worktree that two undos
// hold is held until the later one runs out, in its words.
func TestUndoHolds(t *testing.T) {
	now := time.Date(2027, 1, 2, 15, 17, 0, 0, time.UTC)
	undos, record := undosAt(t, &now)
	first := record("thread.archive", undo.Part{ID: "a:1", Data: []byte(`"/wt/a"`)})
	now = now.Add(time.Minute)
	second := record("project.remove", undo.Part{ID: "b:1", Data: []byte(`"/wt/a"`)}, undo.Part{ID: "b:2", Data: []byte(`"/wt/b"`)})
	record("thread.rename", undo.Part{ID: "name", Data: []byte(`"/wt/c"`)})
	h := &undoHolds{undos: undos, sources: []holdSource{pathSource("a:", "the archive"), pathSource("b:", "the project's removal")}}

	archive := "kept until 3:27 PM, so the archive can be undone"
	removal := "kept until 3:28 PM, so the project's removal can be undone"
	want := map[string][]worktreeHold{
		first.ID: {{Path: "/wt/a", Until: first.ExpiresAt, Why: archive, Part: holdPart{"the archive", "a:1"}}},
		second.ID: {
			{Path: "/wt/a", Until: second.ExpiresAt, Why: removal, Part: holdPart{"the project's removal", "b:1"}},
			{Path: "/wt/b", Until: second.ExpiresAt, Why: removal, Part: holdPart{"the project's removal", "b:2"}},
		},
	}
	if got := h.byUndo(now); !reflect.DeepEqual(got, want) {
		t.Errorf("byUndo %+v, want %+v", got, want)
	}
	look := h.look()
	local := keptWhy(second.ExpiresAt, time.Now(), "the project's removal") // look says it in the Mac's time
	for path, want := range map[string]string{"/wt/a": local, "/wt/b": local, "/wt/c": "", "/src/web": ""} {
		if got := look(path); got != want {
			t.Errorf("look(%s) = %q, want %q", path, got, want)
		}
	}
	if got := len(h.holders()); got != 2 {
		t.Errorf("%d holders, want one for each path", got)
	}
	// A part that ends does not hold for itself; another undo's hold on the path still does.
	if got := h.holders(holdPart{"the project's removal", "b:1"}, holdPart{"the project's removal", "b:2"}); len(got) != 1 || got[0].Why != keptWhy(first.ExpiresAt, time.Now(), "the archive") {
		t.Errorf("holders past the removal's parts %+v, want the archive's", got)
	}
	var none *undoHolds
	if none.why("/wt/a") != "" || none.holders() != nil {
		t.Error("no holds hold something")
	}
}

func TestKeptWhy(t *testing.T) {
	now := time.Date(2027, 1, 2, 15, 17, 0, 0, time.UTC)
	tests := []struct {
		until time.Time
		what  string
		want  string
	}{
		{now.Add(10 * time.Minute), "the archive", "kept until 3:27 PM, so the archive can be undone"},
		{now.Add(9 * time.Hour), "the archive", "kept until Jan 3 12:17 AM, so the archive can be undone"},
		{time.Time{}, "the archive", "kept while the archive can be undone"},
		{now.Add(10 * time.Minute), "the project's removal", "kept until 3:27 PM, so the project's removal can be undone"},
	}
	for _, tt := range tests {
		if got := keptWhy(tt.until, now, tt.what); got != tt.want {
			t.Errorf("keptWhy(%v, %q) = %q, want %q", tt.until, tt.what, got, tt.want)
		}
	}
}
