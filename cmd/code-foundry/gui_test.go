package main

import (
	"context"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/paths"
)

// opener is a daemon that knows app.open and records what it ran.
type opener struct {
	codefoundryv1connect.UnimplementedCommandServiceHandler
	ran []string
}

func (*opener) List(context.Context, *connect.Request[v1.ListCommandsRequest]) (*connect.Response[v1.ListCommandsResponse], error) {
	return connect.NewResponse(&v1.ListCommandsResponse{Commands: []*v1.Command{{Name: "app.open", Available: true}}}), nil
}

func (o *opener) Invoke(_ context.Context, r *connect.Request[v1.InvokeCommandRequest]) (*connect.Response[v1.InvokeCommandResponse], error) {
	o.ran = append(o.ran, r.Msg.GetName())
	return connect.NewResponse(&v1.InvokeCommandResponse{Message: "opened /app/Code Foundry"}), nil
}

// In a thread, the daemon that runs opens the window: started by the thread's command, it would
// be one of the thread's processes, and its calls the thread's.
func TestGUIFromAThread(t *testing.T) {
	d := &opener{}
	cl, stdout, _ := fakeCommandCLI(t, d)
	cl.local = &fakeLocal{pid: 7}
	cl.getenv = func(k string) string { return map[string]string{paths.EnvThread: "s-1", paths.EnvToken: "tok"}[k] }
	if err := cl.dispatch(t.Context(), []string{"gui"}); err != nil {
		t.Fatal(err)
	}
	if len(d.ran) != 1 || d.ran[0] != "app.open" || !strings.Contains(stdout.String(), "opened") {
		t.Errorf("ran %q, stdout %q; want app.open", d.ran, stdout.String())
	}
}
