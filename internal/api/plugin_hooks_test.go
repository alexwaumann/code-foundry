package api

import (
	"context"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

func TestPluginEnvironmentAPI(t *testing.T) {
	fake, h, _ := newPluginServer(t)
	ctx := context.Background()
	fake.Put(helloPlugin())
	at := time.UnixMilli(1_700_000_000_000)
	fake.PutEnvironment(plugin.Environment{Plugin: "hello", Env: map[string]string{"B": "2", "A": "1"}, PathPrepend: []string{"/h/bin"},
		AddDirs: []string{"/h/data"}, Scope: &pluginsdk.EnvironmentScope{Projects: []string{"p1"}, NoProject: true}, Issues: []string{"env PATH is reserved"}, UpdatedAt: at})
	res, err := h.Environment(ctx, connect.NewRequest(&v1.PluginEnvironmentRequest{Name: "hello"}))
	if err != nil {
		t.Fatal(err)
	}
	e := res.Msg.GetEnvironments()
	if len(e) != 1 || len(e[0].GetEnv()) != 2 || e[0].GetEnv()[0].GetKey() != "A" || e[0].GetEnv()[1].GetKey() != "B" ||
		e[0].GetPathPrepend()[0] != "/h/bin" || e[0].GetAddDirs()[0] != "/h/data" || e[0].GetScope().GetProjects()[0] != "p1" || !e[0].GetScope().GetNoProject() ||
		e[0].GetIssues()[0] != "env PATH is reserved" || !e[0].GetUpdatedAt().AsTime().Equal(at) {
		t.Fatalf("Environment = %v", e)
	}
	if _, err := h.Environment(ctx, connect.NewRequest(&v1.PluginEnvironmentRequest{Name: "nope"})); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("unknown plugin: %v", err)
	}
	if all, err := h.Environment(ctx, connect.NewRequest(&v1.PluginEnvironmentRequest{})); err != nil || len(all.Msg.GetEnvironments()) != 1 {
		t.Errorf("all = %v, %v", all, err)
	}
}
