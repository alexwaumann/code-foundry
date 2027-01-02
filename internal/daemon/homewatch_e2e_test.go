package daemon_test

import (
	"context"
	"errors"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/daemon"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/procscan"
	"github.com/alexwaumann/code-foundry/internal/version"
)

// A daemon whose home is deleted under it ends by itself, the normal way: its children end,
// and it makes nothing at the home's path again, nor takes away what another daemon put there.
func TestDaemonEndsWhenItsHomeIsGone(t *testing.T) {
	// What another daemon started in a new folder at the same path would have written.
	another := map[string]string{"daemon.lock": "1\n", "daemon.port": "1\n", "daemon.token": "another\n", "daemon.sock": ""}
	for _, tt := range []struct {
		name    string
		replace bool
	}{
		{"deleted", false},
		{"another folder there now", true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			// Socket paths must fit in 104 bytes, so the home lives under /tmp.
			cf, err := os.MkdirTemp("/tmp", "cf-gone-")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.RemoveAll(cf) })
			base, _ := filepath.EvalSymlinks(t.TempDir())
			t.Setenv("HOME", base)
			t.Setenv("SHELL", "/bin/sh")
			p := paths.New(cf)

			ctx, stop := context.WithCancel(context.Background())
			var runErr error
			ended := make(chan struct{})
			go func() {
				defer close(ended)
				runErr = daemon.Run(ctx, daemon.Options{Paths: p, Version: version.Info{Version: "test"}, HomeLook: 100 * time.Millisecond})
			}()
			t.Cleanup(func() { // should the test fail
				stop()
				<-ended
			})
			ep := waitEndpoint(t, p)

			// A child: a terminal, which a normal shutdown ends.
			pidFile := filepath.Join(base, "terminal.pid")
			c := client.NewLoopback(ep.BaseURL, ep.Token)
			call, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			if _, err := c.Command.Invoke(call, connect.NewRequest(&v1.InvokeCommandRequest{
				Name: "terminal.new", Args: map[string]string{"no-thread": "true", "argv": `/bin/sh -c "echo \$\$ > ` + pidFile + `; exec sleep 1000"`},
				Yes: true, Confirmed: true, Context: &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI},
			})); err != nil {
				t.Fatal(err)
			}
			pid := 0
			for pid == 0 {
				b, _ := os.ReadFile(pidFile)
				if pid, _ = strconv.Atoi(strings.TrimSpace(string(b))); pid == 0 {
					select {
					case <-call.Done():
						t.Fatal("the terminal did not start")
					case <-time.After(10 * time.Millisecond):
					}
				}
			}
			t.Cleanup(func() { _ = syscall.Kill(pid, syscall.SIGKILL) })

			if err := os.RemoveAll(cf); err != nil {
				t.Fatal(err)
			}
			if tt.replace {
				if err := os.Mkdir(cf, 0o700); err != nil {
					t.Fatal(err)
				}
				for name, text := range another {
					if err := os.WriteFile(filepath.Join(cf, name), []byte(text), 0o600); err != nil {
						t.Fatal(err)
					}
				}
			}
			select {
			case <-ended:
				if runErr != nil {
					t.Fatalf("daemon: %v", runErr)
				}
			case <-time.After(30 * time.Second):
				t.Fatal("the daemon runs on without its home")
			}

			if got, err := procscan.Get(pid); err == nil && !got.Zombie {
				t.Error("the terminal runs on after the daemon ended")
			}
			entries, err := os.ReadDir(cf)
			if !tt.replace {
				if !errors.Is(err, fs.ErrNotExist) {
					t.Fatalf("the home is there again: %v %v", entries, err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			var names []string
			for _, e := range entries {
				names = append(names, e.Name())
			}
			if want := slices.Sorted(maps.Keys(another)); !slices.Equal(names, want) {
				t.Errorf("the other folder holds %v, want %v", names, want)
			}
			for name, text := range another {
				if b, _ := os.ReadFile(filepath.Join(cf, name)); string(b) != text {
					t.Errorf("%s is %q, want %q", name, b, text)
				}
			}
		})
	}
}
