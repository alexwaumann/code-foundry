package command_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// Whoever invokes it through the daemon is not the user's chord (the window presents that
// itself): the CLI, a thread's model, a page's bridge, a plugin. Each is refused, says why,
// and nothing reaches any window. A context cannot talk its way past this: a page and a
// plugin act through the window and send its view.
func TestFileSaveRefusesEveryCaller(t *testing.T) {
	tests := []struct {
		name string
		ctx  command.Context
	}{
		{name: "CLI", ctx: command.Context{}},
		{name: "a thread's model (the CLI with --context-thread)", ctx: command.Context{ActiveThreadID: "s1"}},
		{name: "CLI naming a worktree", ctx: command.Context{ActiveProjectID: "r1", ActiveWorktreePath: "/wt"}},
		{name: "a page's bridge, as its thread", ctx: command.Context{ActiveThreadID: "s1", ActiveProjectID: "r1", ActiveWorktreePath: "/wt", Window: true, Origin: command.OriginPage, ActiveView: "thread"}},
		{name: "a page's bridge, on a page", ctx: command.Context{Window: true, Origin: command.OriginPage, ActiveView: "projects"}},
		{name: "a plugin", ctx: command.Context{ActiveThreadID: "s1", Window: true, Origin: command.OriginPlugin, ActiveView: "thread"}},
		{name: "the window, which does it itself", ctx: inWindow},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := newRegistry()
			emit := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
			if err := command.RegisterView(reg, command.ViewDeps{Emitter: emit}); err != nil {
				t.Fatal(err)
			}
			_, err := reg.Invoke(context.Background(), tt.ctx, "file.save", nil)
			if !errors.Is(err, command.ErrUnavailable) {
				t.Fatalf("err = %v, want ErrUnavailable", err)
			}
			if !strings.Contains(err.Error(), "window") {
				t.Errorf("err = %v, want the reason", err)
			}
			if got := emit.Intents(); len(got) != 0 {
				t.Errorf("intents = %v, want none", got)
			}
		})
	}
}
