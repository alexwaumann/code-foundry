package daemon_test

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/daemon"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/version"
)

func run(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %s: %v\n%s", strings.Join(args, " "), err, out)
	}
}

// bearer adds the loopback token, like the GUI frontend does.
type bearer struct {
	token string
	next  http.RoundTripper
}

func (b bearer) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.token)
	return b.next.RoundTrip(r)
}

// waitEndpoint waits for the daemon at p to write its loopback endpoint: it is up. A
// daemon start under the race detector takes seconds.
func waitEndpoint(t *testing.T, p paths.Paths) client.Endpoint {
	t.Helper()
	deadline := time.Now().Add(60 * time.Second)
	for {
		ep, err := client.ReadEndpoint(p)
		if err == nil {
			return ep
		}
		if time.Now().After(deadline) {
			t.Fatalf("daemon did not start: %v", err)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

// TestProjectEndToEnd runs the daemon and takes a project through its life over the
// token-protected loopback listener: Register -> project.list -> worktree.new -> dirty
// file observed on the event stream -> worktree.delete -> project.remove, then a
// prompt shutdown with the event stream still open.
func TestProjectEndToEnd(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	cfg := filepath.Join(t.TempDir(), "gitconfig")
	if err := os.WriteFile(cfg, []byte("[user]\n\tname = T\n\temail = t@example.com\n[commit]\n\tgpgsign = false\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_CONFIG_GLOBAL", cfg)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")

	// Socket paths must fit in 104 bytes, so the home lives under /tmp.
	home, err := os.MkdirTemp("/tmp", "cf-e2e-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(home) })
	base, _ := filepath.EvalSymlinks(t.TempDir())
	// Projects must be under the user's home; make the fixture's temp dir home.
	t.Setenv("HOME", base)
	origin, projectDir := filepath.Join(base, "origin.git"), filepath.Join(base, "proj")
	run(t, base, "init", "-q", "--bare", "-b", "main", origin)
	run(t, base, "init", "-q", "-b", "main", projectDir)
	if err := os.WriteFile(filepath.Join(projectDir, "README.md"), []byte("hi\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run(t, projectDir, "add", ".")
	run(t, projectDir, "commit", "-q", "-m", "init")
	run(t, projectDir, "remote", "add", "origin", origin)
	run(t, projectDir, "push", "-q", "-u", "origin", "main")

	p := paths.New(home)
	ctx, stop := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- daemon.Run(ctx, daemon.Options{Paths: p, Version: version.Info{Version: "test"}}) }()
	t.Cleanup(func() {
		stop()
		<-done
	})

	ep := waitEndpoint(t, p)
	var protocols http.Protocols
	protocols.SetUnencryptedHTTP2(true)
	hc := &http.Client{Transport: bearer{token: ep.Token, next: &http.Transport{
		Protocols: &protocols, DialContext: (&net.Dialer{}).DialContext,
	}}}
	commands := codefoundryv1connect.NewCommandServiceClient(hc, ep.BaseURL)

	// The client's context is independent of the daemon's, so the shutdown check below
	// sees whether the daemon ends the stream itself.
	cctx, cancelClient := context.WithCancel(context.Background())
	defer cancelClient()
	// as runs a command from where, and reads its JSON into out unless that is nil.
	as := func(where *v1.UiContext, out any, name string, args map[string]string) {
		t.Helper()
		res, err := commands.Invoke(cctx, connect.NewRequest(&v1.InvokeCommandRequest{Name: name, Args: args, Confirmed: true, Context: where}))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if out != nil {
			if err := json.Unmarshal([]byte(res.Msg.GetResultJson()), out); err != nil {
				t.Fatalf("%s: %v in %s", name, err, res.Msg.GetResultJson())
			}
		}
	}
	// invoke runs a command as the CLI does.
	invoke := func(out any, name string, args map[string]string) {
		t.Helper()
		as(&v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI}, out, name, args)
	}
	stream, err := codefoundryv1connect.NewEventServiceClient(hc, ep.BaseURL).Watch(cctx,
		connect.NewRequest(&v1.WatchEventsRequest{Sources: []v1.EventSource{v1.EventSource_EVENT_SOURCE_PROJECT}}))
	if err != nil {
		t.Fatal(err)
	}
	events := make(chan *v1.ProjectEvent, 256)
	go func() {
		defer close(events)
		for stream.Receive() {
			if ev := stream.Msg().GetProject(); ev != nil {
				events <- ev
			}
		}
	}()
	waitFor := func(what string, pred func(*v1.ProjectEvent) bool) {
		t.Helper()
		timeout := time.After(10 * time.Second)
		for {
			select {
			case ev, ok := <-events:
				if !ok {
					t.Fatalf("watch ended waiting for %s: %v", what, stream.Err())
				}
				if pred(ev) {
					return
				}
			case <-timeout:
				t.Fatalf("timed out waiting for %s", what)
			}
		}
	}
	waitFor("initial snapshot", func(ev *v1.ProjectEvent) bool { return ev.GetSnapshot() != nil })

	var added struct{ ID string }
	invoke(&added, "project.add", map[string]string{"path": projectDir})
	id := added.ID
	waitFor("project_updated", func(ev *v1.ProjectEvent) bool { return ev.GetProjectUpdated().GetId() == id })

	var list struct{ Items []struct{ ID, Path string } }
	if invoke(&list, "project.list", nil); len(list.Items) != 1 || list.Items[0].ID != id || list.Items[0].Path != projectDir {
		t.Fatalf("project.list = %v", list)
	}
	var checkouts struct {
		Items []struct {
			Path, Branch string
			Main         bool
		}
	}
	if invoke(&checkouts, "worktree.list", map[string]string{"project": id}); len(checkouts.Items) != 1 ||
		checkouts.Items[0].Path != projectDir || checkouts.Items[0].Branch != "main" || !checkouts.Items[0].Main {
		t.Fatalf("main worktree = %+v", checkouts)
	}

	// The home boundary: outside $HOME is refused; inside, completion marks the project.
	if _, err := commands.Invoke(cctx, connect.NewRequest(&v1.InvokeCommandRequest{Name: "project.add", Args: map[string]string{"path": home},
		Confirmed: true, Context: &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI}})); err == nil || !strings.Contains(err.Error(), "is outside your home directory") {
		t.Fatalf("project.add outside home err = %v", err)
	}
	var folders struct {
		Completion string
		Items      []struct{ Git, Registered bool }
	}
	// The Add Project dialog's, so the window's alone.
	if as(&v1.UiContext{ActiveView: "window"}, &folders, "file.directories", map[string]string{"prefix": "~/pr"}); folders.Completion != "~/proj/" || len(folders.Items) != 1 || !folders.Items[0].Git || !folders.Items[0].Registered {
		t.Fatalf("file.directories ~/pr = %+v", folders)
	}

	var made struct{ Path string }
	invoke(&made, "worktree.new", map[string]string{"project": id, "branch": "e2e/one"})
	wt := made.Path
	realHome, _ := filepath.EvalSymlinks(home) // /tmp is a symlink; worktree paths are resolved
	if wt != filepath.Join(realHome, "worktrees", "_local", "proj", "e2e-one") {
		t.Fatalf("worktree path = %s", wt)
	}

	if err := os.WriteFile(filepath.Join(wt, "dirty.txt"), []byte("x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Asked for, not left to FSEvents: fseventsd can take over ten seconds on a busy machine.
	// That a real stream reaches the store is TestStreamSeesNestedEdits'.
	invoke(nil, "git.fetch", map[string]string{"project": id})
	waitFor("worktree_updated dirty", func(ev *v1.ProjectEvent) bool {
		w := ev.GetWorktreeUpdated()
		return w.GetPath() == wt && w.GetStatus().GetUntracked() == 1 && w.GetStatus().GetDirty()
	})

	invoke(nil, "worktree.delete", map[string]string{"worktree": wt, "force": "true", "delete-branch": "true"})
	waitFor("worktree_removed", func(ev *v1.ProjectEvent) bool { return ev.GetWorktreeRemoved().GetPath() == wt })

	invoke(nil, "project.remove", map[string]string{"project": id})
	waitFor("project_removed", func(ev *v1.ProjectEvent) bool { return ev.GetProjectRemovedId() == id })

	// Shutdown must not wait out the 5s graceful timeout for the open event stream.
	start := time.Now()
	stop()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("daemon.Run = %v", err)
		}
		done <- nil // for the cleanup
	case <-time.After(4 * time.Second):
		t.Fatal("daemon did not shut down promptly with the event stream open")
	}
	if d := time.Since(start); d > 2*time.Second {
		t.Fatalf("shutdown took %v", d)
	}
}
