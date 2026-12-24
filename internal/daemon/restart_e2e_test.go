package daemon_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/daemon"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/version"
)

// A restart comes back: daemon.stopped, written while the daemon ran (a daemon.stop that found
// it not answering), goes before the daemon shuts down, so the window's relaunch and the next
// client start the next daemon.
func TestRestartTakesAwayALeftoverStopMark(t *testing.T) {
	// Socket paths must fit in 104 bytes, so the home lives under /tmp.
	home, err := os.MkdirTemp("/tmp", "cf-e2e-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(home) })
	base, _ := filepath.EvalSymlinks(t.TempDir())
	t.Setenv("HOME", base)
	p := paths.New(home)

	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	done := make(chan error, 1)
	go func() { done <- daemon.Run(ctx, daemon.Options{Paths: p, Version: version.Info{Version: "test"}}) }()
	ep := waitEndpoint(t, p)
	if err := client.MarkStopped(p); err != nil {
		t.Fatal(err)
	}

	c := client.NewLoopback(ep.BaseURL, ep.Token)
	call, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if _, err := c.Command.Invoke(call, connect.NewRequest(&v1.InvokeCommandRequest{
		Name: "app.restart", Confirmed: true, Context: &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI},
	})); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("daemon: %v", err)
		}
	case <-time.After(30 * time.Second):
		t.Fatal("the daemon did not shut down for the restart")
	}
	if client.Stopped(p) {
		t.Error("daemon.stopped is still there: the restart would leave the app off")
	}
}
