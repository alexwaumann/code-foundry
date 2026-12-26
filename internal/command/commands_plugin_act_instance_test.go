package command_test

import (
	"context"
	"errors"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// plugin.act --instance is a click in a page that the window shows: the action goes to that
// instance at once, with the panel's context, and nothing opens or settles. Only the window
// gives the argument, and what the plugin answers comes back as it is.
func TestPluginActOnInstance(t *testing.T) {
	args := map[string]string{"plugin": "hello", "view": "demo", "action": "save", "instance": "hello/demo/thread:s-1", "version": "3"}
	panel := inWindow
	panel.ActiveThreadID = "s-1"
	tests := []struct {
		name    string
		ctx     command.Context
		backend error
		want    connect.Code // 0: ok
	}{
		{"the window", panel, nil, 0},
		{"the CLI", command.Context{}, nil, connect.CodeInvalidArgument},
		{"a thread", command.Context{Thread: "s-1", ActiveView: "thread"}, nil, connect.CodeInvalidArgument},
		{"the plugin refuses", panel, connect.NewError(connect.CodeAborted, errors.New("not now")), connect.CodeAborted},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			b := &commandtest.PluginSurface{Err: tt.backend}
			reg := newRegistry()
			if err := command.RegisterPluginSurface(reg, b, nil); err != nil {
				t.Fatal(err)
			}
			res, err := reg.Invoke(context.Background(), tt.ctx, "plugin.act", args)
			if tt.want != 0 {
				if err == nil || tt.backend != nil && connect.CodeOf(err) != tt.want {
					t.Fatalf("err %v, want %v", err, tt.want)
				}
				if tt.backend == nil && len(b.Requests()) != 0 {
					t.Errorf("refused, yet asked %v", b.Requests())
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			reqs := b.Requests()
			if len(reqs) != 1 {
				t.Fatalf("requests %v, want the act alone", reqs)
			}
			act := reqs[0].(*v1.SurfaceActRequest)
			if act.GetInstance() != "hello/demo/thread:s-1" || act.GetVersion() != 3 || act.GetAction() != "save" || act.GetContext().GetActiveThreadId() != "s-1" {
				t.Errorf("act %v", act)
			}
			if js, _ := res.EncodeJSON(); js != `{"instance":"hello/demo/thread:s-1","phase":"live","pageErrors":[],"version":3,"acted":"save"}` {
				t.Errorf("json %s", js)
			}
		})
	}
}
