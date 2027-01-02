package main

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"testing"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/client"
)

// exits is the failure of a call that ends with this exit code, for ended.
type exits int

func (e exits) Error() string { return fmt.Sprintf("exit code %d", int(e)) }

// ended reports whether err is want: a failure with its exit code (exits), or the error itself.
func ended(err, want error) bool {
	if code, ok := want.(exits); ok {
		return err != nil && (&cli{}).exitCode(failureOf(err)) == int(code)
	}
	return errors.Is(err, want)
}

// answering is a daemon that answers every call the same.
type answering struct {
	codefoundryv1connect.UnimplementedCommandServiceHandler
	res   *v1.InvokeCommandResponse
	err   error
	why   string // why a command is missing
	owner string // who alone may call it, as command.list says
}

func (answering) List(context.Context, *connect.Request[v1.ListCommandsRequest]) (*connect.Response[v1.ListCommandsResponse], error) {
	str, yesno := v1.ArgType_ARG_TYPE_STRING, v1.ArgType_ARG_TYPE_BOOL
	text := &v1.ArgSpec{Name: "text", Type: str, Positional: true}
	return connect.NewResponse(&v1.ListCommandsResponse{Commands: []*v1.Command{
		{Name: "x.do", Available: true, RequiresConfirmation: true, Args: []*v1.ArgSpec{text, {Name: "id", Type: str, Id: true}}},
		{Name: "action.run", Available: true, Args: []*v1.ArgSpec{text, {Name: "wait", Type: yesno}}},
		{Name: "action.output", Available: true, Args: []*v1.ArgSpec{text, {Name: "watch", Type: yesno}}},
	}}), nil
}

func (a answering) Invoke(_ context.Context, req *connect.Request[v1.InvokeCommandRequest]) (*connect.Response[v1.InvokeCommandResponse], error) {
	// command.list by name says why a command is not there, as the daemon does.
	if req.Msg.GetName() == "command.list" {
		name := req.Msg.GetArgs()["command"]
		switch {
		case a.why != "":
			return nil, detailed(connect.CodeFailedPrecondition, a.why, &v1.CommandFailed{Command: "command.list", Code: "unavailable"})
		case a.owner != "":
			return connect.NewResponse(&v1.InvokeCommandResponse{ResultJson: `{"items":[{"name":"` + name + `","internal":"` + a.owner + `"}]}`}), nil
		}
		return nil, detailed(connect.CodeInvalidArgument, "there is no command "+strconv.Quote(name), &v1.CommandFailed{Command: "command.list", Code: "invalid"})
	}
	if a.err != nil {
		return nil, a.err
	}
	return connect.NewResponse(a.res), nil
}

func detailed(code connect.Code, msg string, detail proto.Message) error {
	err := connect.NewError(code, errors.New(msg))
	if d, derr := connect.NewErrorDetail(detail); derr == nil {
		err.AddDetail(d)
	}
	return err
}

// Whatever goes wrong, --json prints one object on stdout with the code, the exit code says what
// a script has to know, and stderr has the words with --json as without.
func TestFailures(t *testing.T) {
	asks := &v1.ConfirmationRequired{Command: "x.do", Message: "Do it?"}
	again := &v1.ConfirmationRequired{Command: "x.do", Message: "Delete it too?", Args: map[string]string{"force": "true"}}
	failedAs := func(code string) *v1.CommandFailed { return &v1.CommandFailed{Command: "x.do", Code: code} }
	plain := func(code connect.Code, msg string) answering {
		return answering{err: connect.NewError(code, errors.New(msg))}
	}
	ran := func(code int32) answering {
		return answering{res: &v1.InvokeCommandResponse{Message: "FAIL a < b\nTest exited (run r-1)", ResultJson: `{"output":"FAIL a < b"}`, ExitCode: code}}
	}
	const exited = `{"error":"Test exited (run r-1)","code":"failed","data":{"output":"FAIL a < b"}}`
	tests := []struct {
		name   string
		args   string
		daemon answering
		exit   int
		stdout string
	}{
		{"a bad argument", "x do", plain(connect.CodeInvalidArgument, "x.do: missing --id"), 2, `{"error":"missing --id","code":"invalid"}`},
		{"not found", "x do", plain(connect.CodeNotFound, "no thing t-1"), 1, `{"error":"no thing t-1","code":"not-found"}`},
		{"a refusal", "x do", plain(connect.CodeFailedPrecondition, "failed precondition: it is archived"), 1, `{"error":"it is archived","code":"not-applicable"}`},
		{"a refusal that may pass", "x do", answering{err: detailed(connect.CodeFailedPrecondition, "failed precondition: it is starting", &v1.PageCallFailure{Code: "unavailable"})}, 1,
			`{"error":"it is starting","code":"unavailable"}`},
		{"GitHub is away", "x do", plain(connect.CodeUnavailable, "cannot reach github"), 1, `{"error":"cannot reach github","code":"unavailable"}`},
		{"rate limited", "x do", plain(connect.CodeResourceExhausted, "rate limited"), 1, `{"error":"rate limited","code":"unavailable"}`},
		{"a timeout", "x do", plain(connect.CodeDeadlineExceeded, "timed out after 1m"), 124, `{"error":"timed out after 1m","code":"timeout"}`},
		{"a tool's words", "x do", plain(connect.CodeUnknown, "To x.git\nerror: failed"), 1, `{"error":"To x.git\nerror: failed","code":"failed"}`},
		{"a bug", "x do", plain(connect.CodeInternal, "boom"), 1, `{"error":"boom","code":"failed"}`},
		{"a read's own code", "x do", answering{err: detailed(connect.CodeFailedPrecondition, "it moved on", &v1.PageCallFailure{Code: "changed"})}, 1,
			`{"error":"it moved on","code":"changed"}`},
		{"a plugin's error", "x do", answering{err: detailed(connect.CodeFailedPrecondition, "no run", failedAs("failed"))}, 1, `{"error":"no run","code":"failed"}`},
		{"a plugin refuses an argument", "x do", answering{err: detailed(connect.CodeInvalidArgument, "bad run", failedAs("invalid"))}, 1, `{"error":"bad run","code":"invalid"}`},
		{"a plugin is not running", "x do", answering{err: detailed(connect.CodeFailedPrecondition, "it crashed", failedAs("unavailable"))}, 1,
			`{"error":"it crashed","code":"unavailable"}`},
		{"a plugin is too slow", "x do", answering{err: detailed(connect.CodeFailedPrecondition, "no answer within 1m", failedAs("timeout"))}, 124,
			`{"error":"no answer within 1m","code":"timeout"}`},

		{"it asks first", "x do", answering{err: detailed(connect.CodeFailedPrecondition, "asks", asks)}, 3,
			`{"error":"Do it?\nRe-run with --yes to confirm.","code":"confirmation-required"}`},
		{"--yes does not answer all of it", "x do --yes", answering{err: detailed(connect.CodeFailedPrecondition, "asks", again)}, 3,
			`{"error":"Delete it too?\n--yes does not answer this; re-run with --force to.","code":"confirmation-required"}`},

		{"done in part", "x do", answering{res: &v1.InvokeCommandResponse{Message: "failed on 1 thread", ResultJson: `{"done":[]}`, ExitCode: 1}}, 1,
			`{"error":"failed on 1 thread","code":"failed","data":{"done":[]}}`},
		{"an exit code alone", "x do", answering{res: &v1.InvokeCommandResponse{ExitCode: 4}}, 4, `{"error":"ended with code 4","code":"failed"}`},

		{"an unknown flag", "x do --nope", answering{}, 2, `{"error":"flag provided but not defined: -nope","code":"invalid"}`},
		{"a word too many", "x do a b", answering{}, 2, `{"error":"unexpected arguments [b] (the first word is the text; did you mean --id a?)","code":"invalid"}`},
		{"an empty id", "x do --id=", answering{}, 2, `{"error":"--id is empty; give an id","code":"invalid"}`},
		{"a group", "x", answering{}, 2, `{"error":"\"x\" is a group of commands: name one of them","code":"invalid"}`},
		{"an unknown command", "y do", answering{}, 2, `{"error":"unknown command \"y do\" (run ` + "`code-foundry commands`" + ` to list commands)","code":"invalid"}`},
		{"a command that is not there now", "y do", answering{why: "y is disabled"}, 1, `{"error":"y is disabled","code":"unavailable"}`},
		{"a command of the window's", "y do", answering{owner: "window"}, 1, `{"error":"y.do is the app's own: only its window runs it","code":"not-applicable"}`},
		{"a flag of a local verb", "version --nope", answering{}, 2, `{"error":"flag provided but not defined: -nope","code":"invalid"}`},

		{"a program's 1", "action run t --wait", ran(1), 1, exited},
		{"a program's 2", "action run t --wait", ran(2), 2, exited},
		{"a program's 124", "action output r-1 --watch", ran(124), 124, exited},
		{"the run is unknown", "action output r-1 --watch", plain(connect.CodeNotFound, "no run"), 125, `{"error":"no run","code":"not-found"}`},
		{"a wait's bad flag", "action output r-1 --watch --nope", answering{}, 125, `{"error":"flag provided but not defined: -nope","code":"invalid"}`},
		{"a wait for what asks first", "action run t --wait", answering{err: detailed(connect.CodeFailedPrecondition, "asks", asks)}, 125,
			`{"error":"Do it?\nRe-run with --yes to confirm.","code":"confirmation-required"}`},
		{"a run that is not waited for", "action run t", plain(connect.CodeInvalidArgument, "no action t"), 2, `{"error":"no action t","code":"invalid"}`},
		{"--wait=false", "action run t --wait=false", plain(connect.CodeNotFound, "no action t"), 1, `{"error":"no action t","code":"not-found"}`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var words string
			for _, asJSON := range []bool{false, true} {
				cl, stdout, stderr := fakeCommandCLI(t, tt.daemon)
				args, want := strings.Fields(tt.args), ""
				if asJSON {
					args, want = append(args, "--json"), tt.stdout+"\n"
				}
				if code := cl.run(t.Context(), args); code != tt.exit {
					t.Errorf("%v: exit code %d, want %d", args, code, tt.exit)
				}
				if got := stdout.String(); got != want && (asJSON || tt.daemon.res == nil) {
					t.Errorf("%v: stdout %q, want %q", args, got, want)
				}
				if stderr.Len() == 0 && (asJSON || stdout.Len() == 0 && tt.daemon.res == nil) {
					t.Errorf("%v: nothing on stderr", args)
				}
				if asJSON && tt.daemon.res == nil && stderr.String() != words {
					t.Errorf("stderr with --json %q, without %q", stderr.String(), words)
				}
				words = stderr.String()
			}
		})
	}
}

// Without a daemon there is no command yet whose flags could say what is asked for.
func TestFailuresWithoutADaemon(t *testing.T) {
	for args, want := range map[string]int{"thread list": 1, "action output r-1 --watch": 125, "action output r-1": 1, "action.run t --wait": 125, "action run t": 1} {
		cl, stdout, stderr := newTestCLI()
		cl.connect = func(context.Context) (*client.Client, error) { return nil, errors.New("daemon cannot start: boom") }
		code := cl.run(t.Context(), append(strings.Fields(args), "--json"))
		if code != want || stdout.String() != `{"error":"daemon cannot start: boom","code":"unavailable"}`+"\n" || stderr.String() != "code-foundry: daemon cannot start: boom\n" {
			t.Errorf("%s: exit code %d, want %d; stdout %q, stderr %q", args, code, want, stdout.String(), stderr.String())
		}
	}
}

// A daemon that refuses who calls has answered: that is no daemon to wait for.
func TestRefusedByTheDaemon(t *testing.T) {
	cl, stdout, _ := newTestCLI()
	refused := connect.NewError(connect.CodePermissionDenied, errors.New("this call came from a process of thread s-1"))
	cl.connect = func(context.Context) (*client.Client, error) { return nil, fmt.Errorf("ping daemon: %w", refused) }
	code := cl.run(t.Context(), []string{"thread", "list", "--json"})
	want := `{"error":"ping daemon: permission_denied: this call came from a process of thread s-1","code":"failed"}` + "\n"
	if code != exitFailed || stdout.String() != want {
		t.Errorf("exit code %d, stdout %q; want %d, %q", code, stdout.String(), exitFailed, want)
	}
}

// --json is the flag, not a word of a text that is spelled like it.
func TestJSONAsText(t *testing.T) {
	cl, stdout, _ := fakeCommandCLI(t, answering{err: connect.NewError(connect.CodeNotFound, errors.New("nothing"))})
	if code := cl.run(t.Context(), []string{"x", "do", "--text", "--json"}); code != 1 || stdout.String() != "" {
		t.Errorf("exit code %d, stdout %q", code, stdout.String())
	}
	cl, stdout, _ = fakeCommandCLI(t, answering{})
	if code := cl.run(t.Context(), []string{"y", "--", "--json"}); code != 2 || stdout.String() != "" {
		t.Errorf("after --: exit code %d, stdout %q", code, stdout.String())
	}
}
