package daemon_test

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/daemon"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/theme"
	"github.com/alexwaumann/code-foundry/internal/version"
)

// askBackground waits for a line, then asks for the background in raw mode and prints the reply
// hex-escaped. The line comes once the test is attached: a shell is removed as soon as it exits.
const askBackground = `read -r _; stty raw -echo; printf '\033]11;?\033\\'; r=$(dd bs=1 count=25 2>/dev/null | od -An -c | tr -d ' \n'); stty sane; printf '\r\nREPLY:%s\r\n' "$r"`

// xterm leaves color queries to the daemon, so the daemon must have colors from the
// moment it starts, and then the GUI's.
func TestTerminalsAnswerColorQueriesFromTheTheme(t *testing.T) {
	home, err := os.MkdirTemp("/tmp", "cf-colors-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(home) })
	userHome := t.TempDir()
	t.Setenv("HOME", userHome)
	// A terminal belongs to a project, and a project is a folder under home.
	project := filepath.Join(userHome, "project")
	if err := os.Mkdir(project, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(project, "ask.sh"), []byte(askBackground), 0o600); err != nil {
		t.Fatal(err)
	}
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
	terminals := codefoundryv1connect.NewTerminalServiceClient(hc, ep.BaseURL)
	ui := codefoundryv1connect.NewUiServiceClient(hc, ep.BaseURL)
	commands := codefoundryv1connect.NewCommandServiceClient(hc, ep.BaseURL)

	cctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	run := func(name string, args map[string]string) string {
		t.Helper()
		res, err := commands.Invoke(cctx, connect.NewRequest(&v1.InvokeCommandRequest{Name: name, Args: args, Confirmed: true,
			Context: &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI}}))
		if err != nil {
			t.Fatal(err)
		}
		return res.Msg.GetResultJson()
	}
	run("project.add", map[string]string{"path": project})
	reply := func() string {
		t.Helper()
		var created struct{ ID string }
		if err := json.Unmarshal([]byte(run("terminal.new", map[string]string{"cwd": project, "argv": "/bin/sh ask.sh"})), &created); err != nil {
			t.Fatal(err)
		}
		stream, err := terminals.Attach(cctx, connect.NewRequest(&v1.AttachRequest{Id: created.ID}))
		if err != nil {
			t.Fatal(err)
		}
		defer stream.Close()
		var out strings.Builder
		for asked := false; stream.Receive(); {
			if !asked {
				asked = true
				if _, err := terminals.Write(cctx, connect.NewRequest(&v1.WriteTerminalRequest{Id: created.ID, Data: []byte("\n")})); err != nil {
					t.Fatal(err)
				}
			}
			out.Write(stream.Msg().GetSnapshot().GetData())
			out.Write(stream.Msg().GetOutput().GetData())
			if stream.Msg().GetExited() != nil {
				return out.String()
			}
		}
		t.Fatalf("attach ended before the exit: %v; output %q", stream.Err(), out.String())
		return ""
	}

	// Nothing published: the default dark theme's surface, #0d1117.
	if got, want := reply(), "REPLY:033]11;rgb:0d0d/1111/1717033\\"; !strings.Contains(got, want) {
		t.Errorf("before a publish: want %q in %q", want, got)
	}

	f := theme.DefaultFrame(theme.SchemeDark)
	f.Vars["--cf-surface"] = "#21252b"
	if _, err := ui.PublishTheme(cctx, connect.NewRequest(&v1.PublishThemeRequest{Id: "atom-one-dark", Scheme: f.Scheme, Vars: f.Vars})); err != nil {
		t.Fatal(err)
	}
	if got, want := reply(), "REPLY:033]11;rgb:2121/2525/2b2b033\\"; !strings.Contains(got, want) {
		t.Errorf("after a publish: want %q in %q", want, got)
	}
}
