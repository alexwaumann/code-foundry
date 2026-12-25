package main

import (
	"cmp"
	"context"
	"errors"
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
	// asked: the call waits for the user's yes, as a thread's does.
	asked bool
}

func (*stopping) List(context.Context, *connect.Request[v1.ListCommandsRequest]) (*connect.Response[v1.ListCommandsResponse], error) {
	return connect.NewResponse(&v1.ListCommandsResponse{Commands: []*v1.Command{
		{Name: "daemon.stop", Available: true},
		{Name: "app.restart", Available: true, Args: []*v1.ArgSpec{{Name: "window", Type: v1.ArgType_ARG_TYPE_BOOL}}},
	}}), nil
}

func (s *stopping) Invoke(context.Context, *connect.Request[v1.InvokeCommandRequest]) (*connect.Response[v1.InvokeCommandResponse], error) {
	if s.asked {
		return connect.NewResponse(&v1.InvokeCommandResponse{Message: "asked", ResultJson: `{"requestId":"rq-1","state":"pending"}`}), nil
	}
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
		{"it goes", []string{"daemon", "stop"}, stopping{gone: 3}, time.Minute, 4, "restarting\n", ""},
		{"another has its place", []string{"app", "restart"}, stopping{gone: 3, next: 2}, time.Minute, 4, "restarting\n", ""},
		{"gone at once", []string{"daemon", "stop"}, stopping{}, time.Minute, 1, "restarting\n", ""},
		{"json stays one value", []string{"daemon", "stop", "--json"}, stopping{gone: 1}, time.Minute, 2, "{}\n", ""},
		{"it stays", []string{"daemon", "stop"}, stopping{gone: 1 << 30}, 20 * time.Millisecond, 0, "restarting\n",
			"warning: the old daemon has not stopped after 20ms\n"},
		// The window alone: the daemon goes on, and nothing waits for it.
		{"only the window", []string{"app", "restart", "--window"}, stopping{gone: 1 << 30}, time.Minute, 0, "restarting\n", ""},
		// A thread's call waits for the user's yes: nothing stops yet, and nothing waits for it.
		{"waits for the user's yes", []string{"app", "restart"}, stopping{gone: 1 << 30, asked: true}, 20 * time.Millisecond, 0, "asked\n", ""},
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
			cl := &cli{stdout: &stdout, stderr: &stderr, connect: func(context.Context) (*client.Client, error) { return c, nil }, local: &fakeLocal{pid: 1}}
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

// fakeLocal is a daemon of the CLI's local verbs: pid answers, or none with 0. hung is one that
// holds the lock and does not answer; a start then gets startPID (the hung one, should it answer
// after all) or startErr.
type fakeLocal struct {
	pid      int
	hung     int
	startPID int
	startErr error
	started  bool
	marked   bool
}

func (f *fakeLocal) Runs(context.Context) (int, error) {
	if f.hung != 0 {
		return 0, &client.HungError{PID: f.hung, Lock: "/home/daemon.lock"}
	}
	return f.pid, nil
}

func (f *fakeLocal) Start(context.Context) (int, error) {
	if f.startErr != nil {
		return 0, f.startErr
	}
	f.pid, f.started = cmp.Or(f.startPID, 9), true
	return f.pid, nil
}

func (f *fakeLocal) MarkStopped() error {
	f.marked = true
	return nil
}

// daemon.start, and daemon.stop with no daemon, are the CLI's own: no daemon is there to ask.
func TestDaemonStartAndStopWithoutADaemon(t *testing.T) {
	for _, tt := range []struct {
		name          string
		args          []string
		pid           int
		stdout        string
		started, mark bool
	}{
		{"start", []string{"daemon", "start"}, 0, "started the daemon (pid 9)\n", true, false},
		{"start, dotted", []string{"daemon.start", "--json"}, 0, `{"pid":9,"started":true}` + "\n", true, false},
		{"start one that runs", []string{"daemon", "start"}, 4, "the daemon runs already (pid 4)\n", false, false},
		{"stop none", []string{"daemon", "stop", "--yes"}, 0, "no daemon runs; it stays off until `code-foundry daemon start` starts it\n", false, true},
		{"stop none, json", []string{"daemon.stop", "--json"}, 0, `{"threadsInterrupted":0}` + "\n", false, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var stdout, stderr strings.Builder
			f := &fakeLocal{pid: tt.pid}
			cl := &cli{stdout: &stdout, stderr: &stderr, local: f,
				connect: func(context.Context) (*client.Client, error) { t.Fatal("asked the daemon"); return nil, nil }}
			if code := cl.run(t.Context(), tt.args); code != 0 {
				t.Fatalf("exit %d, stderr %q", code, stderr.String())
			}
			if stdout.String() != tt.stdout || f.started != tt.started || f.marked != tt.mark {
				t.Errorf("stdout %q, started %t, marked %t; want %q, %t, %t", stdout.String(), f.started, f.marked, tt.stdout, tt.started, tt.mark)
			}
		})
	}
}

// A daemon that holds the lock and does not answer (stopped, or a machine too busy for the probe)
// is not none: daemon.stop says so and writes nothing, and daemon.start does not claim to have
// started the one that was there.
func TestDaemonStartAndStopWithAHungDaemon(t *testing.T) {
	const hung = "a daemon (pid 77) holds /home/daemon.lock but does not answer"
	for _, tt := range []struct {
		name           string
		args           []string
		local          fakeLocal
		code           int
		stdout, stderr string
	}{
		{"stop", []string{"daemon", "stop", "--yes"}, fakeLocal{hung: 77}, 1, "", hung},
		{"stop, json", []string{"daemon.stop", "--json"}, fakeLocal{hung: 77}, 1, `"code":"unavailable"`, hung},
		{"start, and it answers after all", []string{"daemon", "start"}, fakeLocal{hung: 77, startPID: 77}, 0,
			"the daemon runs already (pid 77); it did not answer at first\n", ""},
		{"start, json", []string{"daemon.start", "--json"}, fakeLocal{hung: 77, startPID: 77}, 0, `{"pid":77,"started":false}` + "\n", ""},
		{"start once it let go", []string{"daemon", "start"}, fakeLocal{hung: 77, startPID: 78}, 0, "started the daemon (pid 78)\n", ""},
		{"start, and it stays hung", []string{"daemon", "start"},
			fakeLocal{hung: 77, startErr: errors.New("daemon cannot start: a daemon (pid 77, from /home/daemon.lock) holds the lock but does not answer")}, 1,
			"", "daemon cannot start"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var stdout, stderr strings.Builder
			f := tt.local
			cl := &cli{stdout: &stdout, stderr: &stderr, local: &f,
				connect: func(context.Context) (*client.Client, error) { t.Fatal("asked the daemon"); return nil, nil }}
			if code := cl.run(t.Context(), tt.args); code != tt.code {
				t.Fatalf("exit %d, want %d; stderr %q", code, tt.code, stderr.String())
			}
			if f.marked {
				t.Error("wrote daemon.stopped beside a daemon that runs")
			}
			if tt.code == 0 && stdout.String() != tt.stdout || tt.code != 0 && !strings.Contains(stdout.String(), tt.stdout) {
				t.Errorf("stdout %q, want %q", stdout.String(), tt.stdout)
			}
			if !strings.Contains(stderr.String(), tt.stderr) {
				t.Errorf("stderr %q, want it to say %q", stderr.String(), tt.stderr)
			}
		})
	}
}
