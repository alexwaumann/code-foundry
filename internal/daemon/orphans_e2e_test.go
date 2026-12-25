package daemon_test

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/childproc"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/daemon"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/procscan"
	"github.com/alexwaumann/code-foundry/internal/version"
)

// daemonToKill is the config home of the daemon TestDaemonToKill runs, in a process of its own.
const daemonToKill = "CF_TEST_DAEMON_TO_KILL"

func TestDaemonToKill(t *testing.T) {
	home := os.Getenv(daemonToKill)
	if home == "" {
		t.Skip("the process TestNextDaemonStopsWhatADeadOneLeft kills")
	}
	t.Fatal(daemon.Run(context.Background(), daemon.Options{Paths: paths.New(home), Version: version.Info{Version: "test"}}))
}

// claudeThatStays never answers and outlives its stdin, as a Claude in mid-turn does, with a
// command in a process group of its own. A thread's Claude notes which earlier one still runs.
const claudeThatStays = `#!/bin/sh
case "$*" in *"--session-id "*|*"--resume "*) ;; *) exit 1 ;; esac
set -m
for pid in $(cat "$HOME/pids/claude" "$HOME/pids/command" 2>/dev/null); do
	kill -0 "$pid" 2>/dev/null && echo "$pid" >> "$HOME/pids/still-there"
done
sh -c 'echo $$ >> "$HOME/pids/command"; exec sleep 1000' &
echo $$ >> "$HOME/pids/claude"
wait
`

// A daemon killed by SIGKILL leaves the processes it started. The next one stops them before
// it starts anything, so that no thread has two Claudes; what left them for good stays.
func TestNextDaemonStopsWhatADeadOneLeft(t *testing.T) {
	cf, err := os.MkdirTemp("/tmp", "cf-dead-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(cf) })
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("SHELL", "/bin/sh")
	write := func(name, text string, mode os.FileMode) string {
		t.Helper()
		path := filepath.Join(home, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), mode); err != nil {
			t.Fatal(err)
		}
		return path
	}
	write("pids/.keep", "", 0o600)
	claude := write("bin/claude", claudeThatStays, 0o700)
	if err := os.WriteFile(filepath.Join(cf, "settings.toml"), fmt.Appendf(nil, "[advanced]\nclaude_path = %q\n[threads]\nauto_name = false\n", claude), 0o600); err != nil {
		t.Fatal(err)
	}
	stays := func(kind string) string { return `echo $$ >> "$HOME/pids/` + kind + `"; exec sleep 1000` }
	write("stuck/plugin.json", `{"name": "stuck", "displayName": "P", "version": "0.1.0", "description": "P.", "protocol": 2, "exec": ["bin/run"]}`, 0o600)
	write("stuck/bin/run", "#!/bin/sh\n[ ! -e \"$HOME/pids/backend\" ] || exit 1\n"+stays("backend"), 0o700) // once: the next daemon need not wait for it
	project := filepath.Dir(write("project/README.md", "", 0o600))

	p := paths.New(cf)
	t.Cleanup(func() {
		childproc.NewLedger(p.Children(), slog.New(slog.DiscardHandler)).StopLeft(context.Background())
	}) // should the test fail
	dead := exec.Command(os.Args[0], "-test.run=^TestDaemonToKill$")
	dead.Env = append(os.Environ(), daemonToKill+"="+cf)
	if err := dead.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = dead.Process.Kill(); _ = dead.Wait() })
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	invoke := func(c *client.Client, name string, args map[string]string) error {
		_, err := c.Command.Invoke(ctx, connect.NewRequest(&v1.InvokeCommandRequest{Name: name, Args: args, Yes: true, Confirmed: true,
			Context: &v1.UiContext{ActiveWorktreePath: project, Origin: v1.CallOrigin_CALL_ORIGIN_CLI}}))
		return err
	}
	// later runs a command that waits for a process that does not answer: refused is why it
	// did not even start it.
	refused := make(chan error, 8)
	later := func(c *client.Client, name string, args map[string]string) {
		go func() {
			if err := invoke(c, name, args); err != nil {
				refused <- fmt.Errorf("%s: %w", name, err)
			}
		}()
	}
	// pids waits until kind's process has said it runs, n times.
	pids := func(kind string, n int) []int {
		t.Helper()
		for {
			b, _ := os.ReadFile(filepath.Join(home, "pids", kind))
			if f := strings.Fields(string(b)); len(f) >= n {
				var out []int
				for _, s := range f {
					pid, err := strconv.Atoi(s)
					if err != nil {
						t.Fatal(err)
					}
					t.Cleanup(func() { _ = syscall.Kill(pid, syscall.SIGKILL) })
					out = append(out, pid)
				}
				return out
			}
			select {
			case err := <-refused:
				t.Fatalf("%s did not start: %v", kind, err)
			case <-time.After(10 * time.Millisecond):
			}
		}
	}

	ep := waitEndpoint(t, p)
	c := client.NewLoopback(ep.BaseURL, ep.Token)
	for _, cmd := range []struct {
		name string
		args map[string]string
	}{
		{"project.add", map[string]string{"path": project}},
		{"action.add", map[string]string{"name": "Serve", "project": project, "mode": "background",
			"command": `(set -m; sh -c 'echo $$ >> "$HOME/pids/left"; exec sleep 1000' >/dev/null 2>&1 &); ` + stays("action")}},
		{"action.run", map[string]string{"action": "Serve"}},
		{"terminal.new", map[string]string{"cwd": project, "argv": `/bin/sh -c "trap '' HUP; echo \$\$ >> $HOME/pids/terminal; exec sleep 1000"`}},
	} {
		if err := invoke(c, cmd.name, cmd.args); err != nil {
			t.Fatalf("%s: %v", cmd.name, err)
		}
	}
	later(c, "thread.new", map[string]string{"prompt": "Go"})
	later(c, "plugin.install", map[string]string{"ref": filepath.Join(home, "stuck"), "enable": "true", "watch": "true", "build": stays("build")})
	was := map[string]int{}
	for _, kind := range []string{"claude", "command", "action", "left", "terminal", "backend", "build"} {
		was[kind] = pids(kind, 1)[0]
	}
	if err := dead.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = dead.Wait()
	for _, f := range []string{p.Port(), p.Token()} { // the dead one's, for waitEndpoint
		if err := os.Remove(f); err != nil {
			t.Fatal(err)
		}
	}
	runs := func(pid int) bool {
		got, err := procscan.Get(pid)
		return err == nil && !got.Zombie
	}
	for kind, pid := range was {
		if !runs(pid) {
			t.Errorf("%s went with the daemon: this test shows nothing about it", kind)
		}
	}

	next, stop := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- daemon.Run(next, daemon.Options{Paths: p, Version: version.Info{Version: "test"}}) }()
	t.Cleanup(func() {
		stop()
		<-done
	})
	ep = waitEndpoint(t, p)
	for kind, pid := range was {
		if got, want := runs(pid), kind == "left"; got != want {
			t.Errorf("%s runs once the next daemon is up: %v, want %v", kind, got, want)
		}
	}
	c = client.NewLoopback(ep.BaseURL, ep.Token)
	listed, err := c.Command.Invoke(ctx, connect.NewRequest(&v1.InvokeCommandRequest{Name: "thread.list", Context: &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI}}))
	if err != nil {
		t.Fatal(err)
	}
	id, _, _ := strings.Cut(listed.Msg.GetMessage(), " ")
	refused = make(chan error, 8) // what the dead daemon owed answers for
	later(c, "thread.send", map[string]string{"thread": id, "text": "Go on"})
	if got := pids("claude", 2); slices.Contains(got[1:], was["claude"]) {
		t.Errorf("Claudes %v: the first one again", got)
	}
	pids("command", 2) // it says so after the look at the earlier ones, and goes with the test
	if b, err := os.ReadFile(filepath.Join(home, "pids", "still-there")); err == nil {
		t.Errorf("the second Claude started beside %s", b)
	}
}
