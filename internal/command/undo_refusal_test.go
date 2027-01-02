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

// A part whose way back is refused for a reason that may pass stays in the undo, for another run;
// one that the same call always gets (not-applicable) is final, as any other failure is. So is a
// question that comes after other parts were put back: the undo keeps that part, and the next run
// asks it.
func TestOnlyARefusalThatMayPassKeepsItsPart(t *testing.T) {
	// The code that a command's failure carries, as internal/store/plugin CommandErrorCode reads it.
	codeOf := func(err error) pageapi.ErrorCode {
		var coded *pageapi.Error
		if errors.As(err, &coded) {
			return coded.Code
		}
		return pageapi.Failed
	}
	asks := &ConfirmError{Command: "test.put", Message: "Put b back?"}
	tests := []struct {
		name string
		// refusal is the way back's answer for the part b; a is always put back.
		refusal error
		code    pageapi.ErrorCode
		kept    bool
	}{
		{"it may pass", Passing("no window to ask in"), pageapi.Unavailable, true},
		{"it asks after a was put back", asks, pageapi.ConfirmationRequired, true},
		{"the same call gets it again", NotApplicable("the folder has no git"), pageapi.NotApplicable, false},
		{"it failed", errors.New("the disk is full"), pageapi.Failed, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := NewRegistry()
			err := r.RegisterAll(
				Command{Name: "test.put", Title: "Put Back", Category: "Test", Args: []ArgSpec{{Name: "part", Type: String}},
					Run: func(_ context.Context, _ Context, a Args) (Result, error) {
						if a.String("part") == "b" {
							return Result{}, tt.refusal
						}
						return Result{}, nil
					}},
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
			u := undo.Undo{ID: "u-000000000001", Command: "test.change", Label: "Changed", Parts: []undo.Part{{ID: "a"}, {ID: "b"}}}
			ran, left, err := runWayBack(t.Context(), r, Context{Window: true, ActiveView: "projects"}, u, codeOf)
			if err != nil {
				t.Fatal(err)
			}
			if len(ran.Done) != 1 || ran.Done[0] != "a" || len(ran.Refused) != 1 || ran.Refused[0].Code != tt.code {
				t.Fatalf("ran %+v, want a put back and b refused with %s", ran, tt.code)
			}
			if kept := len(left) == 1 && left[0].ID == "b" && len(ran.Kept) == 1 && ran.Kept[0] == "b"; kept != tt.kept || (!tt.kept && (len(left) != 0 || len(ran.Kept) != 0)) {
				t.Errorf("kept %v (left %+v), want b kept %v", ran.Kept, left, tt.kept)
			}
			if msg := undoMessage(u, ran); strings.Contains(msg, "tries again") != tt.kept {
				t.Errorf("the answer %q, want it to say the undo keeps b: %v", msg, tt.kept)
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
