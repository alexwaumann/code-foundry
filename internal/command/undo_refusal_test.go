package command

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A way back refused for a reason that may pass leaves the undo live, for another run. One that
// the same call always gets (not-applicable) uses it up, as any other failure does.
func TestOnlyARefusalThatMayPassKeepsTheUndo(t *testing.T) {
	// The code that a command's failure carries, as internal/store/plugin CommandErrorCode reads it.
	codeOf := func(err error) pageapi.ErrorCode {
		var coded *pageapi.Error
		if errors.As(err, &coded) {
			return coded.Code
		}
		return pageapi.Failed
	}
	tests := []struct {
		name    string
		refusal error
		code    pageapi.ErrorCode
		used    bool
	}{
		{"it may pass", Passing("no window to ask in"), pageapi.Unavailable, false},
		{"the same call gets it again", NotApplicable("the folder has no git"), pageapi.NotApplicable, true},
		{"it failed", errors.New("the disk is full"), pageapi.Failed, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := NewRegistry()
			err := r.RegisterAll(
				Command{Name: "test.put", Title: "Put Back", Category: "Test", Args: []ArgSpec{{Name: "part", Type: String}},
					Run: func(context.Context, Context, Args) (Result, error) { return Result{}, tt.refusal }},
				Command{Name: "test.change", Title: "Change", Category: "Test",
					Run: func(context.Context, Context, Args) (Result, error) { return Result{}, nil },
					Undo: &Undo{
						Class:   undo.Exact,
						Prepare: func(context.Context, Context, Args) (UndoPlan, error) { return UndoPlan{Label: "Changed"}, nil },
						Stands:  func(context.Context, undo.Part) (undo.Where, string) { return undo.AsLeft, "" },
						Back: func(_ context.Context, p undo.Part) (UndoCall, error) {
							return UndoCall{Command: "test.put", Args: map[string]string{"part": p.ID}}, nil
						},
					}},
			)
			if err != nil {
				t.Fatal(err)
			}
			u := undo.Undo{ID: "u-000000000001", Command: "test.change", Label: "Changed", Parts: []undo.Part{{ID: "a"}}}
			ran, used, err := runWayBack(t.Context(), r, Context{Window: true, ActiveView: "projects"}, u, codeOf)
			if err != nil {
				t.Fatal(err)
			}
			if used != tt.used || len(ran.Done) != 0 || len(ran.Refused) != 1 || ran.Refused[0].Code != tt.code {
				t.Errorf("used %v, ran %+v; want used %v and the part refused with %s", used, ran, tt.used, tt.code)
			}
		})
	}
}

// An undo that ran out says when, as the user reads the time: the day too for one of another day.
func TestAnUndoThatRanOutSaysWhen(t *testing.T) {
	now := time.Date(2027, 1, 2, 15, 0, 0, 0, time.Local)
	for at, want := range map[time.Time]string{
		now.Add(-5 * time.Minute): "the undo u-1 ran out at 14:55",
		now.Add(-20 * time.Hour):  "the undo u-1 ran out at Jan 1 19:00",
	} {
		err := undoGone("u-1", &undo.ExpiredError{At: at}, now)
		var coded *pageapi.Error
		if connect.CodeOf(err) != connect.CodeNotFound || !errors.As(err, &coded) || coded.Code != pageapi.NotFound || !strings.Contains(err.Error(), want) {
			t.Errorf("got %v, want not-found with %q", err, want)
		}
	}
}
