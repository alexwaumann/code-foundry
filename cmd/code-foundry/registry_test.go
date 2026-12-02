package main

import (
	"bytes"
	"errors"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// failed is an Invoke error with a CommandFailed detail, as the daemon sends a command's
// own failure.
func failed(code connect.Code, msg string) error {
	ce := connect.NewError(code, errors.New(msg))
	if d, err := connect.NewErrorDetail(&v1.CommandFailed{Command: "project.create"}); err == nil {
		ce.AddDetail(d)
	}
	return ce
}

func TestInvokeFailed(t *testing.T) {
	tests := []struct {
		name       string
		err        error
		wantErr    error // errUsage, errReported, or nil for a returned error
		wantText   string
		wantStderr string
	}{
		{"caller mistake", connect.NewError(connect.CodeInvalidArgument, errors.New("bad")), errUsage, "",
			"code-foundry project.create: bad\nRun `code-foundry help project.create` for usage.\n"},
		{"a missing arg: exit 2 with the pointer", connect.NewError(connect.CodeInvalidArgument, errors.New("project.create: missing --project (default: the active project; there is none)")),
			errUsage, "", "code-foundry project.create: missing --project (default: the active project; there is none)\nRun `code-foundry help project.create` for usage.\n"},
		{"a state: exit 1, no pointer", connect.NewError(connect.CodeFailedPrecondition, errors.New("failed precondition: worktree /wt/a is in use: thread s-1; --force removes it anyway")),
			errReported, "", "code-foundry project.create: worktree /wt/a is in use: thread s-1; --force removes it anyway\n"},
		{"unavailable here: exit 1, no pointer", connect.NewError(connect.CodeFailedPrecondition, errors.New("project.create: not available in this context: project already has an origin remote")),
			errReported, "", "code-foundry project.create: not available in this context: project already has an origin remote\n"},
		{"not found: exit 1, no pointer", connect.NewError(connect.CodeNotFound, errors.New("no thread id ends in \"3ec0\"")),
			errReported, "", "code-foundry project.create: no thread id ends in \"3ec0\"\n"},
		{"one line from the tool", connect.NewError(connect.CodeUnknown, errors.New("GraphQL: Name already exists on this account")), nil,
			"project.create: GraphQL: Name already exists on this account (unknown)", ""},
		{"several lines from the tool, as is", connect.NewError(connect.CodeUnknown, errors.New("To https://github.com/me/x.git\n ! [rejected] main -> main\nerror: failed to push")),
			errReported, "", "code-foundry project.create failed:\nTo https://github.com/me/x.git\n ! [rejected] main -> main\nerror: failed to push\n"},
		{"a plugin's error: its words, exit 1", failed(connect.CodeFailedPrecondition, "no run selected"), errReported, "",
			"code-foundry project.create: no run selected\n"},
		{"a plugin's invalid argument: exit 1, no help pointer", failed(connect.CodeInvalidArgument, "project.create: unknown run 12"), errReported, "",
			"code-foundry project.create: unknown run 12\n"},
		{"a plugin down: exit 1", failed(connect.CodeFailedPrecondition, "not available in this context: plugin x is failed (boom); run `code-foundry plugin restart x`"),
			errReported, "", "code-foundry project.create: not available in this context: plugin x is failed (boom); run `code-foundry plugin restart x`\n"},
		{"a timeout: its words", connect.NewError(connect.CodeDeadlineExceeded, errors.New("timed out after 1m")), nil,
			"project.create: timed out after 1m", ""},
		{"other codes", connect.NewError(connect.CodeInternal, errors.New("took too long\nreally")), nil,
			"project.create: took too long\nreally (internal)", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var stderr bytes.Buffer
			cl := &cli{stderr: &stderr}
			err := cl.invokeFailed("project.create", tt.err)
			switch {
			case tt.wantErr != nil && !errors.Is(err, tt.wantErr):
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			case tt.wantErr == nil && (err == nil || err.Error() != tt.wantText):
				t.Fatalf("err = %v, want %q", err, tt.wantText)
			}
			if stderr.String() != tt.wantStderr {
				t.Errorf("stderr = %q, want %q", stderr.String(), tt.wantStderr)
			}
		})
	}
}

// The daemon gives a call with no origin and no view the strict path, so every call the CLI
// makes has to say what it is, from a thread or not.
func TestUiContextSaysItIsTheCLI(t *testing.T) {
	cl := &cli{}
	for _, cf := range []*contextFlags{{}, {thread: "s-1"}} {
		got, err := cl.uiContext(cf)
		if err != nil {
			t.Fatal(err)
		}
		if got.GetOrigin() != v1.CallOrigin_CALL_ORIGIN_CLI {
			t.Errorf("thread %q: Origin = %v", cf.thread, got.GetOrigin())
		}
	}
}

// A context-bound arg that defaults to the working directory gives way to the matching
// --context-* flag: a worktree path to --context-worktree, project.github.publish's
// project (a string) to --context-project.
func TestContextFlagsOverrideTheWorkingDirectory(t *testing.T) {
	path := &v1.ArgSpec{Name: "worktree", Type: v1.ArgType_ARG_TYPE_PATH, DefaultToCwd: true, ContextBound: true}
	project := &v1.ArgSpec{Name: "project", Type: v1.ArgType_ARG_TYPE_STRING, DefaultToCwd: true, ContextBound: true}
	tests := []struct {
		name string
		cf   contextFlags
		spec *v1.ArgSpec
		want bool
	}{
		{"no flags: the worktree is the cwd", contextFlags{}, path, false},
		{"--context-worktree: the worktree", contextFlags{worktree: "/wt"}, path, true},
		{"--context-project leaves the worktree", contextFlags{project: "r1"}, path, false},
		{"no flags: the project is the cwd's", contextFlags{}, project, false},
		{"--context-project: the project", contextFlags{project: "r1"}, project, true},
		{"--context-worktree leaves the project", contextFlags{worktree: "/wt"}, project, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := tt.cf.overrides(tt.spec); got != tt.want {
				t.Errorf("overrides = %v, want %v", got, tt.want)
			}
		})
	}
}
