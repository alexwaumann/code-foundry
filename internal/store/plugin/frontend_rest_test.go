package plugin_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// A plugin's page types nothing into a shell, and does not install, turn on or off, update,
// restart or remove plugins, as its backend does not: an HTML page may, asked as its thread is
// (TestArtifactActions). Its quick terminal it may open, without a command for it.
func TestPluginPagesTypeNothingAndManageNoPlugins(t *testing.T) {
	e, _, _ := actionEnv(t)
	reg := &calls{CommandHost: e.reg}
	e.opts.Commands = reg
	board, linked, _, call := e.frontendCalls()
	board.Interactive, linked.Interactive = true, true
	const typesNothing, manages = "a plugin's page does not call terminal.send", "a plugin's page does not call plugin."
	for _, tc := range []struct {
		name, args string
		want       error
		why        string
	}{
		{"terminal.send", `{"terminal":"t-1","run":"make"}`, plugin.ErrFailedPrecondition, typesNothing},
		{"terminal.send", `{"terminal":"t-1","keys":["Enter"]}`, plugin.ErrFailedPrecondition, typesNothing},
		// Without run or text, it runs the shell's last command again.
		{"terminal.send", `{"terminal":"t-1"}`, plugin.ErrFailedPrecondition, typesNothing},
		{"terminal.quick", `{"thread":"s-1","run":"make"}`, plugin.ErrInvalidArgument, "run"},
		{"plugin.install", `{"ref":"/w/other","enable":true}`, plugin.ErrFailedPrecondition, manages},
		{"plugin.enable", `{"plugin":"other"}`, plugin.ErrFailedPrecondition, manages},
		{"plugin.enable", `{"plugin":"demo","enabled":false}`, plugin.ErrFailedPrecondition, manages},
		{"plugin.update", `{}`, plugin.ErrFailedPrecondition, manages},
		{"plugin.restart", `{"plugin":"demo"}`, plugin.ErrFailedPrecondition, manages},
		{"plugin.uninstall", `{"plugin":"other"}`, plugin.ErrFailedPrecondition, manages},
	} {
		for _, page := range []plugin.FrontendCall{board, linked} {
			page.Command, page.ArgsJSON = tc.name, tc.args
			if _, err := e.m.CallFrontend(t.Context(), page); !errors.Is(err, tc.want) || !strings.Contains(err.Error(), tc.why) {
				t.Errorf("%s %s: %v, want %v for %q", tc.name, tc.args, err, tc.want, tc.why)
			}
		}
	}
	if reg.name != "" {
		t.Fatalf("a refused action ran %s", reg.name)
	}
	call(linked, false, "terminal.quick", `{"thread":"s-1"}`, nil)
	if reg.name != "terminal.quick" || reg.args["run"] != "" {
		t.Errorf("ran %s %v, want terminal.quick without run", reg.name, reg.args)
	}
}
