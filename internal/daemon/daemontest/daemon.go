// Package daemontest runs the whole daemon for a test, on scratch homes and with nothing of the
// user's: the list of what each action changes (actions.go) and the check that it is true
// (check.go).
package daemontest

import (
	"context"
	"crypto/rand"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/daemon"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/version"
)

// Daemon is a running daemon.
type Daemon struct {
	*client.Client
	// Root is the user's home, in which the projects are. Claude is the folder of what the
	// fake claude goes by.
	Root, Claude string
	Paths        paths.Paths
	endpoint     client.Endpoint
	// Active is the checkout that the user has before them, none at first.
	Active  string
	commits time.Time
	// reads are the app's resources as the commands of the reads have them.
	reads api.DataSource
}

// trash is the daemon's Trash, a folder beside the user's home ("Trash"): a test does not
// put anything in the Trash of whoever runs it.
func (d *Daemon) trash(path string) (string, error) {
	bin := filepath.Join(d.Root, "Trash")
	if err := os.MkdirAll(bin, 0o700); err != nil {
		return "", err
	}
	went := filepath.Join(bin, filepath.Base(path))
	return went, os.Rename(path, went)
}

// Start runs a daemon until the test ends. github answers for GitHub, nil if nobody is logged in.
func Start(t *testing.T, github func(*gh.Options)) *Daemon {
	t.Helper()
	// Not t.TempDir: the daemon's socket is in it, and its path may have 104 characters.
	root, err := os.MkdirTemp("/tmp", "cf-e2e-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(root) })
	if root, err = filepath.EvalSymlinks(root); err != nil {
		t.Fatal(err)
	}
	home := filepath.Join(root, ".code-foundry")
	if err := os.Mkdir(home, 0o700); err != nil {
		t.Fatal(err)
	}
	d := &Daemon{Root: root, Claude: filepath.Join(root, "fake"), Paths: paths.New(home), commits: time.Date(2026, time.January, 1, 0, 0, 0, 0, time.UTC)}
	if err := os.Rename(dbtest.Path(t), d.Paths.DB()); err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(d.Claude, "bin")
	if err := os.MkdirAll(bin, 0o700); err != nil {
		t.Fatal(err)
	}
	build := exec.Command("go", "build", "-o", filepath.Join(bin, "fakeclaude"), "github.com/alexwaumann/code-foundry/cmd/fakeclaude")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build cmd/fakeclaude: %v\n%s", err, out)
	}
	d.Write(t, "fake/bin/claude", standInClaude, 0o700)
	d.Write(t, "fake/bin/gh", standInGh, 0o700)
	d.Write(t, "fake/bin/git-remote-standin", standInRemote, 0o700)
	d.Write(t, "fake/gitconfig", "[user]\n\tname = T\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n[http]\n\tproxy = http://127.0.0.1:1\n", 0o600)
	for k, v := range map[string]string{
		"HOME": root, "PATH": bin + ":" + os.Getenv("PATH"), "SHELL": "/bin/sh",
		"GIT_CONFIG_GLOBAL": filepath.Join(d.Claude, "gitconfig"), "GIT_CONFIG_NOSYSTEM": "1",
		// Should a real gh be run all the same, it has no login and no way out.
		"GH_CONFIG_DIR": filepath.Join(root, "no-login"), "GH_TOKEN": "", "GITHUB_TOKEN": "", "HTTPS_PROXY": "http://127.0.0.1:1",
		"CF_FAKE_CLAUDE": filepath.Join(d.Claude, "turns.jsonl"), "CF_FAKE_CLAUDE_MCP": filepath.Join(testdata, "mcp.jsonl"),
		// The plugin and skill registries refresh on the update tick, 30 s after the daemon
		// starts. A story that took that long on a busy machine had the refresh land inside
		// whatever action ran then, which then changed skill.search or skill.list
		// without saying so. No story is about the tick: it comes after the story.
		"CODE_FOUNDRY_UPDATE_DELAY": "24h",
	} {
		t.Setenv(k, v)
	}
	d.Write(t, "fake/turns.jsonl", "", 0o600)
	d.Write(t, "fake/marketplaces.json", "[]", 0o600)
	settings := fmt.Sprintf("[advanced]\ngh_path = %q\nclaude_path = %q\n[projects]\nfetch_interval_seconds = 0\n[threads]\nauto_name = false\n[layout]\nthreads_open_as = \"panes\"\n",
		filepath.Join(bin, "gh"), filepath.Join(bin, "claude"))
	if err := os.WriteFile(filepath.Join(home, "settings.toml"), []byte(settings), 0o600); err != nil {
		t.Fatal(err)
	}

	ctx, stop := context.WithCancel(context.Background())
	done := make(chan error, 1)
	reads := make(chan api.DataSource, 1)
	go func() {
		done <- daemon.Run(ctx, daemon.Options{Paths: d.Paths, Version: version.Info{Version: "test"}, GitHub: github,
			Reads: func(r api.DataSource) { reads <- r }, Trash: d.trash})
	}()
	t.Cleanup(func() {
		stop()
		<-done
	})
	for d.Client == nil {
		select {
		case err := <-done:
			done <- err
			t.Fatalf("the daemon ended: %v", err)
		case <-time.After(10 * time.Millisecond):
			if ep, err := client.ReadEndpoint(d.Paths); err == nil {
				d.Client, d.endpoint = client.NewLoopback(ep.BaseURL, ep.Token), ep
			}
		}
	}
	d.reads = <-reads // before the daemon serves
	return d
}

// as is the daemon as the CLI in a thread's Claude process has it, or in an agent search's
// ("search"): with the credential which that process was given.
func (d *Daemon) as(t *testing.T, who string) *client.Client {
	t.Helper()
	for {
		b, err := os.ReadFile(filepath.Join(d.Claude, "token-"+who))
		if err == nil {
			return client.NewLoopback(d.endpoint.BaseURL, strings.TrimSpace(string(b)))
		}
		select {
		case <-t.Context().Done():
			t.Fatalf("the Claude of %s got no credential: %v", who, err)
		case <-time.After(10 * time.Millisecond):
		}
	}
}

// standInClaude is cmd/fakeclaude for a thread. With a fake/keeps it keeps that thread's
// conversation, as Claude does: one answer, of 777 tokens. What claude -p is asked once it
// answers itself, and the skills' marketplaces are those of fake/marketplaces.json.
// It leaves the credential it was given where Daemon.as finds it.
const standInClaude = `#!/bin/sh
fake="$HOME/fake" args="$*"
case "$args" in
*stream-json*)
	[ -z "$CODE_FOUNDRY_TOKEN" ] || {
		echo "$CODE_FOUNDRY_TOKEN" > "$fake/token-$$" && mv "$fake/token-$$" "$fake/token-${CODE_FOUNDRY_THREAD:-search}"
	}
	[ ! -e "$fake/keeps" ] || case "$args" in *"--session-id "*)
		rm "$fake/keeps"
		id="${args##*--session-id }"
		mkdir -p "$HOME/.claude/projects/kept"
		echo '{"type":"assistant","uuid":"u-1","timestamp":"2026-01-01T00:00:00Z","message":{"id":"msg_1","role":"assistant","model":"claude-haiku-5-5","content":[{"type":"text","text":"Hi"}],"usage":{"input_tokens":4,"output_tokens":777,"cache_read_input_tokens":0}}}' > "$HOME/.claude/projects/kept/${id%% *}.jsonl"
	esac
	exec "$fake/bin/fakeclaude" "$@" ;;
"plugin marketplace list --json") cat "$fake/marketplaces.json" ;;
"plugin list --json") echo "[]" ;;
"plugin "*) ;;
*) echo "Tables and lists" ;;
esac
`

// standInGh is the gh of the actions that run it. The repositories it knows are the bare ones
// in Root: o/app is app.git. A pull request that it has opened is fake/opened.
const standInGh = `#!/bin/sh
bare="$HOME/$(basename -- "$3").git"
case "$1 $2" in
"pr create") touch "$HOME/fake/opened" && echo https://github.com/o/web/pull/90 ;;
"repo clone") exec git clone -q "$bare" "$4" ;;
"repo create") git init -q --bare "$bare" && git -C "$5" remote add origin "$bare" && git -C "$5" push -q origin HEAD ;;
*) exit 1 ;;
esac
`

// standInRemote is how git reaches a repository on GitHub whose remote.<name>.vcs is standin:
// the bare one of the same name in Root.
const standInRemote = `#!/bin/sh
exec git remote-ext "$1" "git %s $HOME/$(basename "$2")"
`

// testdata has the captures that cmd/fakeclaude plays.
var testdata = func() string {
	_, file, _, _ := runtime.Caller(0)
	return filepath.Join(filepath.Dir(file), "..", "..", "claudestream", "testdata")
}()

// Write makes a file in Root, and the folders around it.
func (d *Daemon) Write(t *testing.T, name, text string, mode os.FileMode) {
	t.Helper()
	path := filepath.Join(d.Root, name)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), mode); err != nil {
		t.Fatal(err)
	}
}

// Git runs git in a folder of Root. Each commit is a minute after the one before: git counts
// in seconds, so two of this moment would look the same or not, as it happens.
func (d *Daemon) Git(t *testing.T, dir string, args ...string) {
	t.Helper()
	d.commits = d.commits.Add(time.Minute)
	for i, a := range args {
		args[i] = strings.ReplaceAll(a, "$Root", d.Root)
	}
	cmd := exec.Command("git", args...)
	cmd.Dir = filepath.Join(d.Root, dir)
	cmd.Env = append(os.Environ(), "GIT_COMMITTER_DATE="+d.commits.Format(time.RFC3339), "GIT_AUTHOR_DATE="+d.commits.Format(time.RFC3339))
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %s: %v\n%s", strings.Join(args, " "), err, out)
	}
}

// window opens an app window as the daemon sees one, a GUI client's events stream, until the test
// ends, and gives its id. A page's question waits for the user in the window that acted
// (InvokeCommandRequest.window), and the daemon asks none that no window shows.
func (d *Daemon) window(t *testing.T) string {
	t.Helper()
	id := "w-" + rand.Text()
	ctx, cancel := context.WithCancel(context.Background())
	stream, err := d.Events.Watch(ctx, connect.NewRequest(&v1.WatchEventsRequest{ClientKind: v1.ClientKind_CLIENT_KIND_GUI, ClientId: id, Visible: true, Focused: true}))
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	if !stream.Receive() {
		cancel()
		t.Fatalf("the window's events: %v", stream.Err())
	}
	// It reads what comes, as a window does, so that the daemon never waits for it.
	done := make(chan struct{})
	go func() {
		defer close(done)
		for stream.Receive() {
		}
	}()
	t.Cleanup(func() {
		cancel()
		<-done
		_ = stream.Close()
	})
	return id
}
