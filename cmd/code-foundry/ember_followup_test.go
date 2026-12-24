package main

import (
	"context"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/paths"
)

type followUpCLI struct{ fakeCommands }

func (*followUpCLI) List(context.Context, *connect.Request[v1.ListCommandsRequest]) (*connect.Response[v1.ListCommandsResponse], error) {
	return connect.NewResponse(&v1.ListCommandsResponse{Commands: []*v1.Command{
		{Name: "ember.followup.list", Available: true},
		{Name: "ember.followup.answer", Available: true, Args: []*v1.ArgSpec{
			{Name: "id", Type: v1.ArgType_ARG_TYPE_STRING, Positional: true},
			{Name: "decision", Type: v1.ArgType_ARG_TYPE_ENUM, Positional: true, EnumValues: []string{"allow", "deny"}},
		}},
	}}), nil
}

func TestFollowUpCLICaller(t *testing.T) {
	for _, tc := range []struct {
		name, thread string
		args         []string
	}{
		{"resident", "ember", []string{"ember", "followup", "list"}},
		{"user can reject", "", []string{"ember", "followup", "answer", "p", "deny"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := &followUpCLI{fakeCommands: fakeCommands{res: &v1.InvokeCommandResponse{Message: "ok"}}}
			cl, _, _ := fakeCommandCLI(t, f)
			cl.getenv = func(k string) string {
				if k == paths.EnvThread {
					return tc.thread
				}
				return ""
			}
			err := cl.dispatch(t.Context(), tc.args)
			if err != nil || len(f.invoked) != 1 || f.invoked[0].GetContext().GetActiveThreadId() != tc.thread {
				t.Fatalf("dispatch %v, invoked %v", err, f.invoked)
			}
			if tc.thread == "" && f.invoked[0].GetArgs()["decision"] != "deny" {
				t.Errorf("lost rejection: %v", f.invoked)
			}
		})
	}
}
