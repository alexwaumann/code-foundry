package command_test

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A store's refusal that its store marks as one that may pass (internal/refuse) keeps its part of
// an undo for another run, as undo.run reads it (plugin.CommandErrorCode): raw from the store, or
// as the API's mapper hands it to a command. One that the store leaves unmarked is final.
func TestAStoreRefusalThatMayPassKeepsItsUndoPart(t *testing.T) {
	errStore := errors.New("failed precondition")
	tests := []struct {
		name    string
		refusal error
		code    pageapi.ErrorCode
		kept    bool
	}{
		{"marked, from the store", fmt.Errorf("edit: %w", refuse.Passing("%w: workspace Shop is being set up", errStore)), pageapi.Unavailable, true},
		{"marked, through the API", refuse.Connect(connect.CodeFailedPrecondition, refuse.Passing("%w: workspace Shop is being set up", errStore)), pageapi.Unavailable, true},
		{"unmarked, through the API", connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("%w: web is not in Shop", errStore)), pageapi.NotApplicable, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := command.NewRegistry()
			err := r.RegisterAll(
				command.Command{Name: "test.put", Title: "Put Back", Category: "Test",
					Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
						return command.Result{}, tt.refusal
					}},
				command.Command{Name: "test.change", Title: "Change", Category: "Test",
					Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
						return command.Result{}, nil
					},
					Undo: &command.Undo{
						Class: undo.Exact,
						Prepare: func(context.Context, command.Context, command.Args) (command.UndoPlan, error) {
							return command.UndoPlan{Label: "Changed"}, nil
						},
						Stands: func(context.Context, undo.Part) (undo.Where, string) { return undo.AsLeft, "" },
						Back: func(context.Context, undo.Part) (command.UndoCall, error) {
							return command.UndoCall{Command: "test.put"}, nil
						},
					}},
			)
			if err != nil {
				t.Fatal(err)
			}
			u := undo.Undo{ID: "u-000000000001", Command: "test.change", Label: "Changed", Parts: []undo.Part{{ID: "a"}}}
			ran, left, err := command.RunWayBack(t.Context(), r, window, u, plugin.CommandErrorCode)
			if err != nil {
				t.Fatal(err)
			}
			if len(ran.Refused) != 1 || ran.Refused[0].Code != tt.code {
				t.Fatalf("ran %+v, want a refused with %s", ran, tt.code)
			}
			if kept := len(left) == 1 && len(ran.Kept) == 1; kept != tt.kept {
				t.Errorf("kept %v (left %+v), want a kept %v", ran.Kept, left, tt.kept)
			}
		})
	}
}
