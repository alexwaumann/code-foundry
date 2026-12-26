package main

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// holdsUntilGone answers List, and holds every Invoke and Clone until its caller goes, telling
// started when one is under way.
type holdsUntilGone struct {
	codefoundryv1connect.UnimplementedCommandServiceHandler
	codefoundryv1connect.UnimplementedProjectServiceHandler
	started chan struct{}
}

func (f *holdsUntilGone) List(context.Context, *connect.Request[v1.ListCommandsRequest]) (*connect.Response[v1.ListCommandsResponse], error) {
	str, flag := v1.ArgType_ARG_TYPE_STRING, v1.ArgType_ARG_TYPE_BOOL
	id := &v1.ArgSpec{Name: "id", Type: str, Positional: true, Id: true}
	return connect.NewResponse(&v1.ListCommandsResponse{Commands: []*v1.Command{
		{Name: "thread.wait", Available: true, ReadOnly: true, Args: []*v1.ArgSpec{id}},
		{Name: "thread.send", Available: true, Args: []*v1.ArgSpec{{Name: "id", Type: str, Id: true}, {Name: "text", Type: str, Positional: true}, {Name: "wait", Type: flag}}},
		{Name: "action.run", Available: true, Args: []*v1.ArgSpec{{Name: "action", Type: str, Positional: true}, {Name: "wait", Type: flag}}},
		{Name: "action.output", Available: true, ReadOnly: true, Args: []*v1.ArgSpec{{Name: "run", Type: str, Positional: true, Id: true}, {Name: "watch", Type: flag}}},
		{Name: "thread.list", Available: true, ReadOnly: true},
		{Name: "git.push", Available: true},
		{Name: "project.add", Available: true, Args: []*v1.ArgSpec{{Name: "repo", Type: str}}},
	}}), nil
}

func (f *holdsUntilGone) Invoke(ctx context.Context, _ *connect.Request[v1.InvokeCommandRequest]) (*connect.Response[v1.InvokeCommandResponse], error) {
	f.started <- struct{}{}
	<-ctx.Done()
	return nil, connect.NewError(connect.CodeCanceled, ctx.Err())
}

func (f *holdsUntilGone) Clone(ctx context.Context, _ *connect.Request[v1.CloneProjectRequest], stream *connect.ServerStream[v1.CloneProjectEvent]) error {
	if err := stream.Send(&v1.CloneProjectEvent{Event: &v1.CloneProjectEvent_Progress{Progress: &v1.CloneProgress{Line: "Cloning into '/p/octo/hello'..."}}}); err != nil {
		return err
	}
	f.started <- struct{}{}
	<-ctx.Done()
	return connect.NewError(connect.CodeCanceled, ctx.Err())
}

// A call that the user stops with Ctrl-C says what that left in the daemon, for the command's
// kind, and never that something was undone; not Go's "context canceled".
func TestAnInterruptSaysWhatGoesOn(t *testing.T) {
	tests := []struct {
		name string
		args []string
		want string
	}{
		{"a wait leaves the thread going", []string{"thread", "wait", "s-1"},
			"code-foundry thread.wait: stopped waiting here; the thread goes on\n"},
		{"send --wait keeps what was sent", []string{"thread", "send", "--id", "s-1", "hi", "--wait"},
			"code-foundry thread.send: stopped here; a message that was sent stays sent, and the thread goes on with it\n"},
		{"run --wait stops a background run", []string{"action", "run", "test", "--wait"},
			"code-foundry action.run: stopped waiting here; a run in the background stops with it, and one in a terminal goes on there\n"},
		{"output --watch leaves the run going", []string{"action", "output", "r-1", "--watch"},
			"code-foundry action.output: stopped following here; the run goes on\n"},
		{"a read changed nothing", []string{"thread", "list"},
			"code-foundry thread.list: stopped here; it only reads, so nothing changed\n"},
		{"a change may go on", []string{"git", "push"},
			"code-foundry git.push: stopped here before the daemon answered; in the daemon it may still go on to its end, as a push or a merge does, or have stopped part way, and nothing it did is undone\n"},
		{"a clone stops and is removed", []string{"project", "add", "--repo", "octo/hello"},
			"code-foundry project.add: stopped here; the clone stops with it and removes what it had cloned, unless it was done already\n"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := &holdsUntilGone{started: make(chan struct{}, 1)}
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
			ctx, interrupt := context.WithCancel(context.Background())
			go func() {
				<-f.started
				interrupt()
			}()
			err := cl.dispatch(ctx, tt.args)
			interrupt()
			if f := (*failure)(nil); !errors.As(err, &f) || f.code != pageapi.Cancelled {
				t.Fatalf("err = %v, want a cancelled failure", err)
			}
			if got := stderr.String(); !strings.HasSuffix(got, tt.want) {
				t.Errorf("stderr = %q, want it to end with %q", got, tt.want)
			}
		})
	}
}
