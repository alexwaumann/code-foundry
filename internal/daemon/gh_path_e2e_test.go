package daemon_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/daemon"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/version"
)

// Creating a pull request runs the gh of advanced.gh_path, not the one on PATH. Neither stand-in
// has a token, so the daemon asks GitHub nothing, and the push goes to a local repository.
func TestCreatePullRequestRunsTheConfiguredGh(t *testing.T) {
	base, _ := filepath.EvalSymlinks(t.TempDir())
	write := func(path, text string, mode os.FileMode) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), mode); err != nil {
			t.Fatal(err)
		}
	}
	standIn := func(dir string, number int) string {
		gh := filepath.Join(base, dir, "gh")
		write(gh, fmt.Sprintf("#!/bin/sh\n[ \"$1 $2\" = \"pr create\" ] || exit 1\necho https://github.com/o/r/pull/%d\n", number), 0o755)
		return gh
	}
	onPath, configured := standIn("path", 1), standIn("configured", 2)
	t.Setenv("PATH", filepath.Dir(onPath)+":"+os.Getenv("PATH"))
	t.Setenv("HOME", base)
	// Should a real gh be run all the same, it has no login and no way out.
	for k, v := range map[string]string{"GH_CONFIG_DIR": filepath.Join(base, "no-login"), "GH_TOKEN": "", "GITHUB_TOKEN": "", "HTTPS_PROXY": "http://127.0.0.1:1"} {
		t.Setenv(k, v)
	}
	write(filepath.Join(base, "gitconfig"), "[user]\n\tname = T\n\temail = t@example.com\n[commit]\n\tgpgsign = false\n[http]\n\tproxy = http://127.0.0.1:1\n", 0o600)
	t.Setenv("GIT_CONFIG_GLOBAL", filepath.Join(base, "gitconfig"))
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")

	origin, checkout := filepath.Join(base, "origin.git"), filepath.Join(base, "proj")
	run(t, base, "init", "-q", "--bare", "-b", "main", origin)
	run(t, base, "init", "-q", "-b", "main", checkout)
	run(t, checkout, "commit", "-q", "--allow-empty", "-m", "first")
	run(t, checkout, "push", "-q", origin, "main")
	run(t, checkout, "switch", "-q", "-c", "feature")
	run(t, checkout, "commit", "-q", "--allow-empty", "-m", "work")
	run(t, checkout, "remote", "add", "origin", "git@github.com:o/r.git")
	// GitHub's end of the connection is origin: what git wants to run there runs here.
	ssh := filepath.Join(base, "ssh")
	write(ssh, fmt.Sprintf("#!/bin/sh\nfor last; do :; done\nexec \"${last%%%% *}\" '%s'\n", origin), 0o755)
	run(t, checkout, "config", "core.sshCommand", "'"+ssh+"'")
	run(t, checkout, "config", "ssh.variant", "simple")

	home, err := os.MkdirTemp("/tmp", "cf-e2e-") // short: a socket is in it
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(home) })
	write(filepath.Join(home, "settings.toml"), fmt.Sprintf("[advanced]\ngh_path = %q\n[projects]\nfetch_interval_seconds = 0\n", configured), 0o600)
	p := paths.New(home)
	ctx, stop := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- daemon.Run(ctx, daemon.Options{Paths: p, Version: version.Info{Version: "test"}}) }()
	t.Cleanup(func() {
		stop()
		<-done
	})
	ep := waitEndpoint(t, p)
	hc := &http.Client{Transport: bearer{token: ep.Token, next: http.DefaultTransport}}

	commands := codefoundryv1connect.NewCommandServiceClient(hc, ep.BaseURL)
	invoke := func(name string, uctx *v1.UiContext, args map[string]string) string {
		t.Helper()
		uctx.Origin = v1.CallOrigin_CALL_ORIGIN_CLI
		res, err := commands.Invoke(ctx, connect.NewRequest(&v1.InvokeCommandRequest{Name: name, Args: args, Context: uctx}))
		if err != nil {
			t.Fatal(err)
		}
		return res.Msg.GetResultJson()
	}
	var added struct{ ID string }
	if err := json.Unmarshal([]byte(invoke("project.add", &v1.UiContext{}, map[string]string{"path": checkout})), &added); err != nil {
		t.Fatal(err)
	}
	created := invoke("pr.create", &v1.UiContext{ActiveProjectId: added.ID, ActiveWorktreePath: checkout}, nil)
	if !strings.Contains(created, `"https://github.com/o/r/pull/2"`) {
		t.Errorf("created %s, want the one of the configured gh", created)
	}
}
