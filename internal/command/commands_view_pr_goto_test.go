package command_test

import (
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// pr.goto is listed in the palette under View as Go to Pull Request, has no chord, and works
// from anywhere: every view, with or without a thread, and the CLI.
func TestPullRequestGoto(t *testing.T) {
	reg := command.NewRegistry()
	if err := command.RegisterView(reg, command.ViewDeps{Emitter: &commandtest.Emitter{}}); err != nil {
		t.Fatal(err)
	}
	c, ok := reg.Get("pr.goto")
	if !ok {
		t.Fatal("pr.goto not registered")
	}
	if len(c.Keybindings) != 0 || c.NoPalette || c.Category != "View" || c.Title != "Go to Pull Request" {
		t.Errorf("pr.goto = %v nopalette=%v %q %q; want no chord, listed under View as Go to Pull Request", c.Keybindings, c.NoPalette, c.Category, c.Title)
	}
	tests := []struct {
		name string
		ctx  command.Context
	}{
		{name: "thread", ctx: command.Context{ActiveThreadID: "s1", ActiveProjectID: "r1", ActiveView: "thread"}},
		{name: "composer", ctx: command.Context{ActiveView: "compose"}},
		{name: "projects page", ctx: command.Context{ActiveView: "projects"}},
		{name: "CLI", ctx: command.Context{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if !c.Available(tt.ctx) {
				t.Errorf("unavailable in %+v", tt.ctx)
			}
		})
	}
}
