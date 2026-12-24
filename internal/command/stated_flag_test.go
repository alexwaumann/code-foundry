package command_test

import (
	"context"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// A yes/no flag that is given is a value: said twice it is the same twice, true or false. Only
// leaving it out toggles (docs/CONTRACT.md).
func TestAStatedFlagNeverToggles(t *testing.T) {
	const thread = "s-aaaa00000001"
	layout := newLayoutFixture(t)
	term := newTermLayoutFixture(t)
	emit := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
	view := command.NewRegistry()
	if err := command.RegisterView(view, command.ViewDeps{Emitter: emit}); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		cmd  string
		reg  *command.Registry
		flag string
		args map[string]string
		is   func() bool
	}{
		// The window's own: only it runs thread.info.
		{"thread.info", layout.reg, "open", map[string]string{"thread": thread}, func() bool {
			return *layout.state().Threads[thread].Info
		}},
		{"pane.collapse", layout.reg, "on", map[string]string{"pane": "p-right"}, func() bool {
			_, p := layout.state().FindPane("p-right")
			return p.Collapsed
		}},
		{"terminal.quick", term.reg, "open", map[string]string{"thread": thread}, func() bool {
			ts := term.state().Threads[thread]
			return ts != nil && ts.Quick != nil && ts.Quick.Open
		}},
		{"pane.fullscreen", view, "on", nil, func() bool {
			all := emit.Intents()
			mode := all[len(all)-1].GetShowView().GetParams()["mode"]
			if mode == "toggle" {
				t.Error("pane.fullscreen: a stated value was sent as a toggle")
			}
			return mode == "on"
		}},
	} {
		t.Run(tt.cmd, func(t *testing.T) {
			for _, v := range []string{"false", "false", "true", "true", "false", "false"} {
				args := map[string]string{tt.flag: v}
				for k, a := range tt.args {
					args[k] = a
				}
				by := fromCLI
				if tt.cmd == "thread.info" {
					by = command.Context{Window: true, ActiveView: "thread"}
				}
				if _, err := tt.reg.Invoke(context.Background(), by, tt.cmd, args); err != nil {
					t.Fatalf("--%s=%s: %v", tt.flag, v, err)
				}
				if got := tt.is(); got != (v == "true") {
					t.Fatalf("after --%s=%s: %v", tt.flag, v, got)
				}
			}
		})
	}
}
