package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/daemon"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/version"
)

// startTestDaemon runs a daemon in-process on a fresh home under /tmp (t.TempDir paths
// can exceed macOS's socket path limit) and returns a client for it.
func startTestDaemon(t *testing.T) *client.Client {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "cf-cli-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	p := paths.New(dir)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- daemon.Run(ctx, daemon.Options{Paths: p, Version: version.Info{Version: "test"}}) }()
	t.Cleanup(func() {
		cancel()
		if err := <-done; err != nil {
			t.Errorf("daemon.Run: %v", err)
		}
	})
	c := client.New(p)
	// A daemon start under the race detector takes about four seconds on a laptop (it
	// writes the skills, opens the DB and its migrations, and brings up three listeners)
	// and longer on a shared CI runner, so the deadline leaves room: a test that waits
	// a little more is better than one that fails on a slow machine.
	deadline := time.Now().Add(60 * time.Second)
	for {
		if _, err := c.Ping(ctx); err == nil {
			return c
		}
		if time.Now().After(deadline) {
			t.Fatal("daemon did not become ready")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

type run struct {
	err            error
	stdout, stderr string
}

func runCLI(c *client.Client, args ...string) run {
	var stdout, stderr bytes.Buffer
	cl := &cli{
		stdout:  &stdout,
		stderr:  &stderr,
		connect: func(context.Context) (*client.Client, error) { return c, nil },
		getwd:   func() (string, error) { return "/work", nil },
		local:   testLocal{c},
	}
	err := cl.dispatch(context.Background(), args)
	return run{err: err, stdout: stdout.String(), stderr: stderr.String()}
}

// testLocal is the test daemon to daemon.start and daemon.stop, which never start or stop the
// daemon of a home of the machine.
type testLocal struct{ c *client.Client }

func (l testLocal) Runs(ctx context.Context) (int, error) {
	ping, err := l.c.Ping(ctx)
	if err != nil {
		return 0, err
	}
	return int(ping.GetPid()), nil
}

func (testLocal) Start(context.Context) (int, error) {
	return 0, errors.New("the test starts no daemon")
}
func (testLocal) MarkStopped() error { return errors.New("the test stops no daemon") }

func TestCLIAgainstDaemon(t *testing.T) {
	c := startTestDaemon(t)
	tests := []struct {
		name       string
		args       []string
		wantErr    error // exits, errAny, or nil
		wantStdout string
		wantStderr string
	}{
		{"commands lists everything", []string{"commands"}, nil, "terminal.kill", ""},
		{"dotted name", []string{"app.status"}, nil, "Code Foundry test", ""},
		{"spaced name", []string{"app", "status"}, nil, "Code Foundry test", ""},
		{"daemon start with one running", []string{"daemon", "start"}, nil, "the daemon runs already (pid ", ""},
		{"guide", []string{"guide"}, nil, "- `thread.new` New Thread\n", ""},
		{"guide thread", []string{"guide", "thread"}, nil, "--key <task-key>", ""},
		{"guide topic", []string{"guide", "terminal"}, nil, "# code-foundry guide: Terminal", ""},
		{"guide unknown topic", []string{"guide", "bogus"}, exits(2), "", `no guide topic "bogus"; topics: thread, action,`},
		{"json result", []string{"app.status", "--json"}, nil, `"version":"test"`, ""},
		{"notify with no GUI", []string{"notification", "post", "hi", "--body", "there", "--toast"}, nil, "no app window is open: nothing was shown", ""},
		{"help for a command", []string{"help", "notification", "post"}, nil, "--toast", ""},
		{"-h on a command", []string{"notification.post", "-h"}, nil, "--body string", ""},
		{"unknown command", []string{"bogus", "thing"}, exits(2), "", `unknown command "bogus thing"`},
		// A bundled plugin starts disabled: its commands are not there, and what to do is said.
		{"a disabled plugin's command", []string{"plugin", "file-viewer", "show", "file"}, exits(1), "",
			"code-foundry: File Viewer is disabled: enable it in Settings → Plugins\n"},
		{"help for a disabled plugin's command", []string{"help", "plugin", "file-viewer", "show", "file"}, exits(1), "",
			"code-foundry: File Viewer is disabled: enable it in Settings → Plugins\n"},
		{"missing required arg", []string{"workspace", "new"}, exits(2), "", `code-foundry workspace.new: missing required argument "name"`},
		{"bad enum", []string{"notification.post", "x", "--level", "loud"}, exits(2), "", "want one of info, warning, error, success"},
		{"missing the active id", []string{"terminal", "kill"}, exits(2), "", "terminal.kill: missing --id (default: the active terminal; there is none)"},
		{"unknown flag", []string{"notification.post", "--nope"}, exits(2), "", "flag provided but not defined: -nope"},
		{"stray positional", []string{"app.status", "extra"}, exits(2), "", "unexpected arguments [extra]"},
		{"no thread outside one", []string{"thread", "get"}, exits(2), "", "thread.get: missing --id (default: the active thread; there is none)"},
		{"git fetch defaults to the working directory", []string{"git", "fetch"}, exits(2), "",
			"code-foundry git.fetch: /work is not inside a registered project: run it inside a project's worktree, or pass --worktree"},
		{"workspace list", []string{"workspace", "list"}, nil, "no workspaces", ""},
		// A refusal says what is wrong, and names only what can be typed.
		{"an unknown workspace", []string{"workspace", "rename", "nope", "x"}, exits(1), "",
			"code-foundry workspace.rename: no workspace \"nope\" (code-foundry workspace list)\n"},
		{"an unknown run", []string{"action", "wait", "r-deadbeef"}, exits(1), "", "code-foundry action.wait: no run \"r-deadbeef\" (code-foundry action runs)\n"},
		{"an unknown notification", []string{"notification", "snooze", "n-nope", "--until", "1h"}, exits(1), "", "code-foundry notification.snooze: no notification n-nope\n"},
		{"a base without a new worktree", []string{"thread", "new", "--worktree", "/work", "--base", "main"}, exits(2), "",
			"code-foundry thread.new: --base only applies with --new-worktree or --new-branch\n"},
		{"args that are not JSON", []string{"data", "read", "thread.get", "--args", "{bad"}, exits(2), "", "data.read: invalid: the arguments are not valid JSON\n"},
		{"subscriptions of no thread", []string{"thread", "subscriptions"}, exits(2), "",
			"code-foundry thread.subscriptions: give a thread with --id, or --all for every thread\n"},
		{"a flag's name without its dashes", []string{"thread", "subscriptions", "all"}, exits(2), "", "unexpected arguments [all] (did you mean --all?)\n"},
		{"subscriptions --all", []string{"thread", "subscriptions", "--all"}, nil, "", ""},
		// Not found: a state, not a usage mistake (exit 1, no pointer to help).
		{"thread checkouts defaults to the working directory", []string{"thread", "checkouts"}, exits(1), "", "no thread has a checkout holding /work\n"},
		{"kebab-case verb with a positional", []string{"workspace", "add-project", "api"}, exits(2), "", "code-foundry workspace.add-project: name the workspace"},
		{"explicit --cwd wins", []string{"thread", "checkouts", "--cwd", "/elsewhere"}, exits(1), "", "no thread has a checkout holding /elsewhere"},
		{"project add prints the CLI hint", []string{"project", "add"}, nil, "code-foundry project add <folder>", ""},
		{"project add resolves a relative folder against the working directory", []string{"project", "add", "rel"}, exits(2), "",
			"code-foundry project.add: /work/rel does not exist"},
		{"project add-workspace needs a folder", []string{"project", "add-workspace"}, exits(2), "",
			`code-foundry project.add-workspace: missing required argument "folder"`},
		{"project add-workspace refuses a folder outside home", []string{"project", "add-workspace", "/"}, exits(2), "", "outside your home directory"},
		{"project clone refuses ssh before the daemon runs gh", []string{"project", "clone", "git@github.com:o/r.git"}, exits(2), "",
			"code-foundry project.clone: SSH URLs are not supported"},
		{"project clone needs a project", []string{"project", "clone"}, exits(2), "", "no repository given"},
		{"project create refuses a dot name", []string{"project", "create", ".hidden"}, exits(2), "",
			`code-foundry project.create: a project name cannot start with "."`},
		// The test daemon's config home is under /tmp, outside the home directory.
		{"project create keeps projects under home", []string{"project", "create", "demo"}, exits(1), "", "outside your home directory"},
		// A project ref written as a relative path is sent absolute (the resolver matches a
		// path only when absolute); a name is sent as is, and its NotFound reads as a sentence.
		{"--project . is the working directory", []string{"project", "refresh", "--project", "."}, exits(2), "",
			"code-foundry project.refresh: /work is not inside a registered project"},
		{"--project ../x is beside it", []string{"project", "refresh", "--project", "../x"}, exits(2), "",
			"code-foundry project.refresh: /x is not inside a registered project"},
		{"an unknown project name", []string{"project", "refresh", "--project", "nope"}, exits(1), "",
			"code-foundry project.refresh: no project \"nope\"\n"},
		// The working directory's project (none here): the resolver names the directory.
		{"project github publish defaults to the working directory", []string{"project", "github", "publish", "--owner", "me", "--visibility", "public"}, exits(2), "",
			"code-foundry project.github.publish: /work is not inside a registered project (code-foundry project list)\nRun `code-foundry help project.github.publish` for usage.\n"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := runCLI(c, tt.args...)
			switch {
			case tt.wantErr == errAny && r.err == nil:
				t.Fatal("err = nil, want an error")
			case tt.wantErr != errAny && !ended(r.err, tt.wantErr):
				t.Fatalf("err = %v, want %v\nstderr: %s", r.err, tt.wantErr, r.stderr)
			}
			if !strings.Contains(r.stdout, tt.wantStdout) {
				t.Errorf("stdout = %q, want containing %q", r.stdout, tt.wantStdout)
			}
			if !strings.Contains(r.stderr, tt.wantStderr) {
				t.Errorf("stderr = %q, want containing %q", r.stderr, tt.wantStderr)
			}
		})
	}

	for _, tt := range []struct {
		name string
		args []string
		want string
	}{
		{"commands shows availability", []string{"commands"}, `(?m)^Terminal\s+terminal\.kill\s+no\s+Kill Terminal$`},
		{"commands with context", []string{"commands", "--context-terminal", "t1"}, `(?m)^Terminal\s+terminal\.kill\s+yes\s`},
		{"project context enables worktree.new", []string{"commands", "--context-project", "r1"}, `(?m)^Project\s+project\.worktree\.new\s+yes\s`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := runCLI(c, tt.args...)
			if r.err != nil || !regexp.MustCompile(tt.want).MatchString(r.stdout) {
				t.Fatalf("err %v, stdout:\n%s\nwant match %s", r.err, r.stdout, tt.want)
			}
		})
	}

	t.Run("empty ids", func(t *testing.T) { testCLIRefusesEmptyIDs(t, c) })

	t.Run("unknown terminal is a clean not-found error", func(t *testing.T) {
		r := runCLI(c, "terminal.kill", "--id", "t1", "--yes")
		if !ended(r.err, exits(1)) || !strings.Contains(r.stderr, "terminal not found: t1") || strings.Contains(r.stderr, "for usage") {
			t.Fatalf("err = %v\nstderr: %s", r.err, r.stderr)
		}
	})
}

var errAny = errors.New("any error")

func TestCLINotifyReachesWatcher(t *testing.T) {
	c := startTestDaemon(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stream, err := c.WatchIntents(ctx)
	if err != nil {
		t.Fatal(err)
	}

	r := runCLI(c, "notification", "post", "hi", "--body", "there", "--toast", "--json")
	if r.err != nil {
		t.Fatalf("notify: %v\n%s", r.err, r.stderr)
	}
	// A WatchIntents stream receives the intent but is no app window.
	var got struct{ Windows int }
	if err := json.Unmarshal([]byte(r.stdout), &got); err != nil || got.Windows != 0 {
		t.Fatalf("stdout = %q (err %v), want no window", r.stdout, err)
	}
	if !stream.Receive() {
		t.Fatalf("stream ended: %v", stream.Err())
	}
	n := stream.Msg().GetNotify()
	if n.GetTitle() != "hi" || n.GetBody() != "there" || n.GetLevel().String() != "LEVEL_INFO" {
		t.Fatalf("intent = %v", stream.Msg())
	}
}
