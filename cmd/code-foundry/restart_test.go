package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/client"
)

// stopping is a daemon that was told to restart: it still answers the pings before gone,
// and then is gone (next is 0) or another one answers.
type stopping struct {
	codefoundryv1connect.UnimplementedCommandServiceHandler
	codefoundryv1connect.UnimplementedHealthServiceHandler
	gone, pings int
	next        int32
}

func (*stopping) List(context.Context, *connect.Request[v1.ListCommandsRequest]) (*connect.Response[v1.ListCommandsResponse], error) {
	return connect.NewResponse(&v1.ListCommandsResponse{Commands: []*v1.Command{
		{Name: "daemon.restart", Available: true}, {Name: "app.restart", Available: true},
	}}), nil
}

func (*stopping) Invoke(context.Context, *connect.Request[v1.InvokeCommandRequest]) (*connect.Response[v1.InvokeCommandResponse], error) {
	return connect.NewResponse(&v1.InvokeCommandResponse{Message: "restarting", ResultJson: "{}"}), nil
}

func (s *stopping) Ping(context.Context, *connect.Request[v1.PingRequest]) (*connect.Response[v1.PingResponse], error) {
	s.pings++
	if s.pings <= s.gone {
		return connect.NewResponse(&v1.PingResponse{Pid: 1}), nil
	}
	if s.next == 0 {
		panic(http.ErrAbortHandler)
	}
	return connect.NewResponse(&v1.PingResponse{Pid: s.next}), nil
}

// A restart returns once the old daemon is gone, so the next command does not get it.
func TestRestartWaitsForTheOldDaemon(t *testing.T) {
	defer func(w, p time.Duration) { stopWait, stopPoll = w, p }(stopWait, stopPoll)
	stopPoll = time.Millisecond
	for _, tt := range []struct {
		name   string
		args   []string
		daemon stopping
		wait   time.Duration
		pings  int // 0: any
		stdout string
		stderr string
	}{
		{"it goes", []string{"daemon", "restart"}, stopping{gone: 3}, time.Minute, 4, "restarting\n", ""},
		{"another has its place", []string{"app", "restart"}, stopping{gone: 3, next: 2}, time.Minute, 4, "restarting\n", ""},
		{"gone at once", []string{"daemon", "restart"}, stopping{}, time.Minute, 1, "restarting\n", ""},
		{"json stays one value", []string{"daemon", "restart", "--json"}, stopping{gone: 1}, time.Minute, 2, "{}\n", ""},
		{"it stays", []string{"daemon", "restart"}, stopping{gone: 1 << 30}, 20 * time.Millisecond, 0, "restarting\n",
			"warning: the old daemon has not stopped after 20ms\n"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			stopWait = tt.wait
			mux := http.NewServeMux()
			mux.Handle(codefoundryv1connect.NewCommandServiceHandler(&tt.daemon))
			mux.Handle(codefoundryv1connect.NewHealthServiceHandler(&tt.daemon))
			srv := httptest.NewServer(mux)
			defer srv.Close()
			c := &client.Client{Command: codefoundryv1connect.NewCommandServiceClient(srv.Client(), srv.URL),
				Health: codefoundryv1connect.NewHealthServiceClient(srv.Client(), srv.URL)}
			var stdout, stderr strings.Builder
			cl := &cli{stdout: &stdout, stderr: &stderr, connect: func(context.Context) (*client.Client, error) { return c, nil }}
			if err := cl.dispatch(t.Context(), tt.args); err != nil {
				t.Fatal(err)
			}
			srv.Close() // waits for the handler whose connection broke
			if stdout.String() != tt.stdout || stderr.String() != tt.stderr {
				t.Errorf("stdout %q, stderr %q; want %q, %q", stdout.String(), stderr.String(), tt.stdout, tt.stderr)
			}
			if tt.pings != 0 && tt.daemon.pings != tt.pings {
				t.Errorf("%d pings, want %d", tt.daemon.pings, tt.pings)
			}
		})
	}
}
