package command_test

import (
	"context"
	"errors"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
)

func TestRegisterRefusesDynamicConfirmLabelWithoutConfirmLabel(t *testing.T) {
	err := newRegistry().Register(command.Command{
		Name: "x.y", Title: "X", Category: "X", Confirm: "Go?",
		DynamicConfirmLabel: func(context.Context, command.Context, command.Args) string { return "Go" },
		Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
			return command.Result{}, nil
		},
	})
	if err == nil {
		t.Fatal("registered DynamicConfirmLabel without ConfirmLabel")
	}
}

// askOf invokes name unconfirmed and returns the question it asks.
func askOf(t *testing.T, reg *command.Registry, uctx command.Context, name string, args map[string]string) *command.ConfirmError {
	t.Helper()
	_, err := reg.Invoke(context.Background(), uctx, name, args)
	var ce *command.ConfirmError
	if !errors.As(err, &ce) {
		t.Fatalf("%s: err = %v, want a confirmation", name, err)
	}
	return ce
}

// terminal.remove of a terminal that runs and is no shell names it by what a user sees of it,
// else its id.
func TestTerminalKillConfirmNamesTheTerminal(t *testing.T) {
	tests := []struct {
		name     string
		terminal *v1.Terminal
		want     string
	}{
		{name: "a plugin's title", terminal: &v1.Terminal{Id: "t9", Foreground: "node x.js", Labels: map[string]string{termlabel.Title: "Dev server"}},
			want: "Kill terminal “Dev server”? Its process is terminated."},
		{name: "an action's name", terminal: &v1.Terminal{Id: "t9", Labels: map[string]string{termlabel.ActionName: "Test"}},
			want: "Kill terminal “Test”? Its process is terminated."},
		{name: "the running job", terminal: &v1.Terminal{Id: "t9", Foreground: "npm run dev"},
			want: "Kill terminal “npm run dev”? Its process is terminated."},
		{name: "idle: the id", terminal: &v1.Terminal{Id: "t9", Foreground: "  "},
			want: "Kill terminal t9? Its process is terminated."},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newFixture(t)
			tt.terminal.State = v1.TerminalState_TERMINAL_STATE_RUNNING
			f.term.Terminals = []*v1.Terminal{tt.terminal}
			ce := askOf(t, f.reg, command.Context{}, "terminal.remove", map[string]string{"terminal": "t9"})
			if ce.Message != tt.want || ce.Label != "Kill" {
				t.Errorf("asked %q (%q), want %q (Kill)", ce.Message, ce.Label, tt.want)
			}
		})
	}
}
