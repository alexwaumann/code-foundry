package main

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/client"
)

// asksTheDaemon lists project.add with its dialog, records every Invoke, and fails a Clone: the
// call that streams a clone here, not the daemon's.
type asksTheDaemon struct {
	codefoundryv1connect.UnimplementedCommandServiceHandler
	codefoundryv1connect.UnimplementedProjectServiceHandler
	invoked []*v1.InvokeCommandRequest
	cloned  int
}

func (f *asksTheDaemon) List(context.Context, *connect.Request[v1.ListCommandsRequest]) (*connect.Response[v1.ListCommandsResponse], error) {
	str, path := v1.ArgType_ARG_TYPE_STRING, v1.ArgType_ARG_TYPE_PATH
	return connect.NewResponse(&v1.ListCommandsResponse{Commands: []*v1.Command{
		{Name: "project.add", Available: true, Dialog: true, Args: []*v1.ArgSpec{
			{Name: "path", Type: path, Positional: true}, {Name: "repo", Type: str}, {Name: "from", Type: str}}},
	}}), nil
}

func (f *asksTheDaemon) Invoke(_ context.Context, req *connect.Request[v1.InvokeCommandRequest]) (*connect.Response[v1.InvokeCommandResponse], error) {
	f.invoked = append(f.invoked, req.Msg)
	return connect.NewResponse(&v1.InvokeCommandResponse{Message: "added"}), nil
}

func (f *asksTheDaemon) Clone(context.Context, *connect.Request[v1.CloneProjectRequest], *connect.ServerStream[v1.CloneProjectEvent]) error {
	f.cloned++
	return connect.NewError(connect.CodeFailedPrecondition, nil)
}

// A call with ask leaves the work to the dialog that the daemon opens: project.add --ask --repo
// is the daemon's Invoke with ask, never the clone that the CLI streams for --repo alone.
func TestAskIsTheDaemons(t *testing.T) {
	tests := []struct {
		name  string
		args  []string
		ask   bool
		clone bool
	}{
		{"--repo alone clones here", []string{"project", "add", "--repo", "octo/hello"}, false, true},
		{"--ask --repo opens the dialog", []string{"project", "add", "--ask", "--repo", "octo/hello"}, true, false},
		{"--ask --repo --from github opens the dialog", []string{"project", "add", "--ask", "--repo", "octo/hello", "--from", "github"}, true, false},
		{"--ask --repo --from new is the daemon's to refuse", []string{"project", "add", "--ask", "--repo", "octo/hello", "--from", "new"}, true, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := &asksTheDaemon{}
			mux := http.NewServeMux()
			mux.Handle(codefoundryv1connect.NewCommandServiceHandler(f))
			mux.Handle(codefoundryv1connect.NewProjectServiceHandler(f))
			srv := httptest.NewServer(mux)
			defer srv.Close()
			c := &client.Client{Command: codefoundryv1connect.NewCommandServiceClient(srv.Client(), srv.URL),
				Project: codefoundryv1connect.NewProjectServiceClient(srv.Client(), srv.URL)}
			var stdout, stderr bytes.Buffer
			cl := &cli{stdout: &stdout, stderr: &stderr, connect: func(context.Context) (*client.Client, error) { return c, nil },
				getwd: func() (string, error) { return "/work", nil }}
			_ = cl.dispatch(context.Background(), tt.args)
			if got := f.cloned > 0; got != tt.clone {
				t.Fatalf("cloned = %v, want %v (stderr %q)", got, tt.clone, stderr.String())
			}
			if tt.clone {
				return
			}
			if len(f.invoked) != 1 {
				t.Fatalf("invoked %d times, want once (stderr %q)", len(f.invoked), stderr.String())
			}
			if req := f.invoked[0]; req.GetAsk() != tt.ask || req.GetArgs()["repo"] != "octo/hello" {
				t.Errorf("Invoke ask = %v, args = %v; want ask %v with the repo", req.GetAsk(), req.GetArgs(), tt.ask)
			}
		})
	}
}
