package guide

import (
	"bytes"
	"context"
	"io"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// registryCommands are every command the daemon registers, as CommandService.List
// answers them (what the guide is made from).
func registryCommands(t *testing.T) []*v1.Command {
	t.Helper()
	reg := command.NewRegistry()
	if err := all.Register(reg, all.Deps{Emitter: &commandtest.Emitter{}}); err != nil {
		t.Fatal(err)
	}
	res, err := api.NewCommand(reg).List(context.Background(), connect.NewRequest(&v1.ListCommandsRequest{IncludeUnavailable: true}))
	if err != nil {
		t.Fatal(err)
	}
	return res.Msg.GetCommands()
}

// A new verb needs a registry entry and nothing else: the index and its topic pick it up,
// and only the registry's mark keeps one out.
func TestIndexFollowsTheRegistry(t *testing.T) {
	for _, tt := range []struct {
		name   string
		cmd    *v1.Command
		listed bool
	}{
		{"a new verb", &v1.Command{Name: "view.gallery", Title: "Show Gallery…", Category: "View"}, true},
		{"a new category", &v1.Command{Name: "chart.show", Title: "Show Chart", Category: "Chart"}, true},
		{"marked", &v1.Command{Name: "view.gallery", Title: "Show Gallery", Category: "View", NoIndex: true}, false},
		{"a plugin's", &v1.Command{Name: "plugin.hello.greet", Title: "Greet", Category: "Plugin"}, false},
	} {
		var index bytes.Buffer
		WriteIndex(&index, append(registryCommands(t), tt.cmd))
		line := "- `" + tt.cmd.GetName() + "` " + strings.TrimSuffix(tt.cmd.GetTitle(), "…") + "\n"
		if strings.Contains(index.String(), line) != tt.listed {
			t.Errorf("%s: listed %t, want %t", tt.name, !tt.listed, tt.listed)
		}
		if err := WriteTopic(io.Discard, []*v1.Command{tt.cmd}, tt.cmd.GetCategory()); (err == nil) != tt.listed {
			t.Errorf("%s: its topic: %v", tt.name, err)
		}
	}
}
