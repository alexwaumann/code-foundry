package command_test

import (
	"slices"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// thread.finished.next is the user's own key, beside thread.needs.next: on cmd+shift+b (free
// until now, so a user's override already on it keeps it), out of the agents' index, under
// View, and never on cmd+b (the sidebar's reserved toggle), which stays reserved.
func TestFinishedNextCommand(t *testing.T) {
	f := newFixture(t)
	c, ok := f.reg.Get("thread.finished.next")
	if !ok {
		t.Fatal("thread.finished.next not registered")
	}
	tests := []struct {
		name      string
		got, want any
	}{
		{"title", c.Title, "Next Finished Thread"},
		{"category", c.Category, "View"},
		{"keybindings", c.Keybindings, []string{"cmd+shift+b"}},
		{"yields to a user's override", c.KeybindingsYield, true},
		{"left out of the index", c.NoIndex, true},
		{"cmd+b stays reserved", slices.Contains(command.ReservedChords, "cmd+b"), true},
		{"cmd+shift+b is not reserved", slices.Contains(command.ReservedChords, "cmd+shift+b"), false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if g, w := tt.got, tt.want; !equalAny(g, w) {
				t.Errorf("%s = %v, want %v", tt.name, g, w)
			}
		})
	}
	if got, err := command.ValidateBinding("cmd+shift+b"); err != nil || got != "cmd+shift+b" {
		t.Errorf("ValidateBinding(cmd+shift+b) = %q, %v; want it bindable", got, err)
	}
}

func equalAny(a, b any) bool {
	if as, ok := a.([]string); ok {
		bs, ok := b.([]string)
		return ok && slices.Equal(as, bs)
	}
	return a == b
}
