package main

import (
	"bytes"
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

// watchDaemons answers each watch with the next of its scripts, as one daemon after the other.
type watchDaemons struct {
	codefoundryv1connect.UnimplementedCommandServiceHandler
	scripts []watchScript
	asked   []*v1.WatchCommandRequest
}

// watchScript is what one daemon sends, and what then ends the watch: nothing for nil.
type watchScript struct {
	sends []*v1.WatchCommandResponse
	end   error
}

func (d *watchDaemons) Watch(ctx context.Context, req *connect.Request[v1.WatchCommandRequest], stream *connect.ServerStream[v1.WatchCommandResponse]) error {
	d.asked = append(d.asked, req.Msg)
	s := d.scripts[len(d.asked)-1]
	for _, m := range s.sends {
		if err := stream.Send(m); err != nil {
			return err
		}
	}
	switch s.end {
	case nil:
		<-ctx.Done()
	case errKilled:
		panic(http.ErrAbortHandler)
	}
	return s.end
}

// errKilled ends a watch in the middle, as a daemon that is killed does.
var errKilled = errors.New("killed")

// interrupted takes a number of lines, after which the user stops the command.
type interrupted struct {
	*bytes.Buffer
	lines int
	stop  func()
}

func (w *interrupted) Write(b []byte) (int, error) {
	n, err := w.Buffer.Write(b)
	if strings.Count(w.String(), "\n") == w.lines {
		w.stop()
	}
	return n, err
}

func watchValue(js string) *v1.WatchCommandResponse { return &v1.WatchCommandResponse{DataJson: js} }

func failedRead(code connect.Code, reason, msg string) error {
	err := connect.NewError(code, errors.New(msg))
	if d, derr := connect.NewErrorDetail(&v1.PageCallFailure{Code: reason}); derr == nil {
		err.AddDetail(d)
	}
	return err
}

func TestWatch(t *testing.T) {
	defer func(p, r time.Duration) { rewaitPause, watchReconnect = p, r }(rewaitPause, watchReconnect)
	rewaitPause = 0
	const again = "code-foundry pr.list: the daemon stopped or restarted; watching again\n"
	beat := &v1.WatchCommandResponse{Heartbeat: &v1.StreamHeartbeat{}}
	gone := connect.NewError(connect.CodeCanceled, errors.New("context canceled"))
	// Over a restart: the next daemon is not ready at first, and begins with a value that has
	// been printed.
	restart := []watchScript{
		{[]*v1.WatchCommandResponse{beat, watchValue(`{"n":1}`), {DataJson: `{"n":1}`, Error: "offline", Code: "unavailable"}, watchValue(`{"n":2}`)}, gone},
		{nil, failedRead(connect.CodeFailedPrecondition, "unavailable", "starting")},
		{[]*v1.WatchCommandResponse{beat, watchValue(`{"n":2}`), watchValue(`{"n":3}`), watchValue(`{"n":2}`)}, nil},
	}
	killed := []watchScript{{[]*v1.WatchCommandResponse{beat, watchValue(`{"n":1}`)}, errKilled}, {[]*v1.WatchCommandResponse{beat, watchValue(`{"n":2}`)}, nil}}
	// The first value comes with a failure, which the next daemon has without a value. Then it is
	// gone, and no later failure brings it back.
	outage := []watchScript{
		{[]*v1.WatchCommandResponse{beat, {DataJson: `{"n":1}`, Error: "offline", Code: "unavailable"}}, gone},
		{[]*v1.WatchCommandResponse{beat, {Error: "offline", Code: "unavailable"}, {Error: "starting", Code: "failed"},
			{Error: "no such thing", Code: "not-found", Cleared: true}, {Error: "offline", Code: "unavailable", Cleared: true}, watchValue(`{"n":1}`)}, nil},
	}
	refused := []watchScript{{nil, failedRead(connect.CodeInvalidArgument, "invalid", `there is no field "x"`)}}
	tests := []struct {
		name      string
		scripts   []watchScript
		json      bool
		reconnect time.Duration
		stdout    string
		stderr    string
		wantErr   error
	}{
		{"values over a restart", restart, false, time.Minute,
			"{\"n\":1}\n{\"n\":2}\n{\"n\":3}\n{\"n\":2}\n", "code-foundry pr.list: unavailable: offline\n" + again, nil},
		{"json", restart, true, time.Minute,
			`{"data":{"n":1}}` + "\n" + `{"data":{"n":1},"error":"offline","code":"unavailable"}` + "\n" + `{"data":{"n":2}}` + "\n" + `{"data":{"n":3}}` + "\n" + `{"data":{"n":2}}` + "\n", again, nil},
		{"an outage", outage, false, time.Minute, "{\"n\":1}\n{\"n\":1}\n", "code-foundry pr.list: unavailable: offline\n" + again +
			"code-foundry pr.list: failed: starting\ncode-foundry pr.list: not-found: no such thing\ncode-foundry pr.list: unavailable: offline\n", nil},
		{"an outage, json", outage, true, time.Minute, `{"data":{"n":1},"error":"offline","code":"unavailable"}` + "\n" + `{"data":{"n":1},"error":"starting","code":"failed"}` + "\n" +
			`{"error":"no such thing","code":"not-found"}` + "\n" + `{"error":"offline","code":"unavailable"}` + "\n" + `{"data":{"n":1}}` + "\n", again, nil},
		{"a daemon that is killed", killed, false, time.Minute, "{\"n\":1}\n{\"n\":2}\n", again, nil},
		{"refused", refused, false, time.Minute, "", "code-foundry pr.list: invalid: there is no field \"x\"\n" +
			"Run `code-foundry help pr.list` for usage.\n", exits(2)},
		{"refused, json", refused, true, time.Minute, `{"error":"there is no field \"x\"","code":"invalid"}` + "\n", "pr.list: invalid:", exits(2)},
		{"no other daemon", []watchScript{{nil, gone}}, false, 0, "", again, errConnLost},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			watchReconnect = tc.reconnect
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			d := &watchDaemons{scripts: tc.scripts}
			_, h := codefoundryv1connect.NewCommandServiceHandler(d)
			srv := httptest.NewServer(h)
			defer srv.Close()
			c := &client.Client{Command: codefoundryv1connect.NewCommandServiceClient(srv.Client(), srv.URL)}
			var stdout, stderr bytes.Buffer
			out := &interrupted{&stdout, strings.Count(tc.stdout, "\n"), cancel}
			cl := &cli{stdout: out, stderr: &stderr, connect: func(context.Context) (*client.Client, error) { return c, nil }}
			err := presentCommandWatch(ctx, cl, c, "pr.list", &v1.UiContext{ActiveThreadId: "s-1"}, map[string]string{"watch": "true", "mine": "true", "select": "a\nb.c"}, tc.json)
			if !ended(err, tc.wantErr) || (err == nil) != (tc.wantErr == nil) {
				t.Errorf("err = %v, want %v", err, tc.wantErr)
			}
			cl.asJSON = tc.json
			cl.finish(err)
			if stdout.String() != tc.stdout {
				t.Errorf("stdout = %q, want %q", stdout.String(), tc.stdout)
			}
			if !strings.Contains(stderr.String(), tc.stderr) || strings.Count(stderr.String(), again) > 1 {
				t.Errorf("stderr = %q, want %q", stderr.String(), tc.stderr)
			}
			if len(d.asked) != len(tc.scripts) {
				t.Errorf("%d watches, want %d", len(d.asked), len(tc.scripts))
			}
			for _, q := range d.asked {
				if q.Name != "pr.list" || len(q.Args) != 2 || q.Args["mine"] != "true" || q.Args["select"] != "a\nb.c" || q.Context.GetActiveThreadId() != "s-1" {
					t.Errorf("asked %v", q)
				}
			}
		})
	}
}

// refusingRead is a daemon whose worktree.list fails.
type refusingRead struct {
	codefoundryv1connect.UnimplementedCommandServiceHandler
	err error
}

func (refusingRead) List(context.Context, *connect.Request[v1.ListCommandsRequest]) (*connect.Response[v1.ListCommandsResponse], error) {
	return connect.NewResponse(&v1.ListCommandsResponse{Commands: []*v1.Command{
		{Name: "worktree.list", Available: true, Args: []*v1.ArgSpec{{Name: "project", Type: v1.ArgType_ARG_TYPE_STRING}}},
	}}), nil
}

func (r refusingRead) Invoke(context.Context, *connect.Request[v1.InvokeCommandRequest]) (*connect.Response[v1.InvokeCommandResponse], error) {
	return nil, r.err
}

func TestReadFailures(t *testing.T) {
	for _, tc := range []struct {
		err    error
		exit   exits
		stdout string
		stderr string
	}{
		{failedRead(connect.CodeFailedPrecondition, "not-found", "no such project"), exits(1),
			`{"error":"no such project","code":"not-found"}` + "\n", "code-foundry worktree.list: not-found: no such project\n"},
		{failedRead(connect.CodeInvalidArgument, "invalid", "invalid argument: no field"), exits(2),
			`{"error":"no field","code":"invalid"}` + "\n", "code-foundry worktree.list: invalid: no field\nRun `code-foundry help worktree.list` for usage.\n"},
	} {
		_, h := codefoundryv1connect.NewCommandServiceHandler(refusingRead{err: tc.err})
		srv := httptest.NewServer(h)
		c := &client.Client{Command: codefoundryv1connect.NewCommandServiceClient(srv.Client(), srv.URL)}
		for _, js := range []bool{true, false} {
			var stdout, stderr bytes.Buffer
			cl := &cli{stdout: &stdout, stderr: &stderr, connect: func(context.Context) (*client.Client, error) { return c, nil },
				getwd: func() (string, error) { return "/work", nil }}
			args, want := []string{"worktree", "list"}, ""
			if js {
				args, want = append(args, "--json"), tc.stdout
			}
			if code := cl.run(t.Context(), args); exits(code) != tc.exit || stdout.String() != want || !strings.HasPrefix(stderr.String(), tc.stderr) {
				t.Errorf("%v: exit code %d, stdout %q, stderr %q", args, code, stdout.String(), stderr.String())
			}
		}
		srv.Close()
	}
}
