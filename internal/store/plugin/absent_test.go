package plugin_test

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// A command of a plugin that is installed but whose commands are not registered says what the
// plugin needs, wherever it is run from: the registry asks the plugin store (command.Absences).
// Any other name that is not registered stays an unknown command.
func TestAbsentPluginCommands(t *testing.T) {
	const commands = `"commands":[{"name":"greet","title":"Greet"}]`
	for _, tt := range []struct {
		name     string
		manifest string // "" installs testManifest("hello")
		enable   bool
		run      string
		says     string // "" for an unknown command
	}{
		{name: "disabled", run: "plugin.hello.greet", says: "Test hello is disabled: enable it in Settings → Plugins"},
		{name: "disabled, a command it does not declare", run: "plugin.hello.nothing", says: "Test hello is disabled: enable it in Settings → Plugins"},
		{name: "made for an older Code Foundry", run: "plugin.hello.greet",
			manifest: `{"name":"hello","displayName":"Hello","version":"0.1.0","protocol":1,"uiVersion":2,"exec":["bin/plugin"],` + commands + `}`,
			says:     "Hello 0.1.0 needs an update to run here: update it in Settings → Plugins"},
		{name: "from before protocols", run: "plugin.hello.greet",
			manifest: `{"name":"hello","version":"0.1.0","exec":["bin/plugin"],` + commands + `}`,
			says:     "hello 0.1.0 needs an update to run here: update it in Settings → Plugins"},
		{name: "made for a newer Code Foundry", run: "plugin.hello.greet",
			manifest: `{"name":"hello","displayName":"Hello","version":"3.0.0","protocol":3,"exec":["bin/plugin"],` + commands + `}`,
			says:     "Hello 3.0.0 needs a newer Code Foundry to run: update Code Foundry"},
		{name: "a manifest that does not load", run: "plugin.hello.greet", manifest: `{"name":`,
			says: "hello cannot load (manifest: plugin.json: unexpected end of JSON input)"},
		{name: "running, a command it does not declare", enable: true, run: "plugin.hello.nothing"},
		{name: "not installed", run: "plugin.gone.greet"},
		{name: "no command after the plugin", run: "plugin.hello"},
		{name: "not a plugin's", run: "thread.nothing"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t, nil)
			pkg := e.install(e.opts.Dir, "hello", "ok", testManifest("hello"))
			if tt.manifest != "" {
				if err := os.WriteFile(filepath.Join(pkg, "plugin.json"), []byte(tt.manifest), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			m := e.start()
			e.reg.SetAbsences(m)
			if tt.enable {
				if _, err := m.Enable(t.Context(), "hello", true); err != nil {
					t.Fatal(err)
				}
				e.waitState("hello", plugin.StateRunning)
			}
			if why := e.reg.WhyAbsent(tt.run); why != tt.says {
				t.Errorf("WhyAbsent = %q, want %q", why, tt.says)
			}
			_, err := e.invoke(tt.run, nil, command.Context{})
			if tt.says == "" {
				if !errors.Is(err, command.ErrUnknownCommand) {
					t.Errorf("invoke: %v, want an unknown command", err)
				}
				return
			}
			var absent *command.AbsentError
			if !errors.As(err, &absent) || err.Error() != tt.says || !errors.Is(err, command.ErrUnavailable) || errors.Is(err, command.ErrUnknownCommand) {
				t.Errorf("invoke: %v", err)
			}
		})
	}
}
