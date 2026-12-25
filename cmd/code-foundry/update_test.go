package main

import (
	"cmp"
	"context"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/internal/store/update"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Only a first install into the default home's app directory touches the shell setup;
// an update of an install, or an install into a scratch home, never re-points the link.
func TestInstallerShellArgs(t *testing.T) {
	const def = "/Users/u/.code-foundry/app"
	skip := []string{"--skip-link", "--skip-path"}
	tests := []struct {
		name           string
		appDir, target string
		want           []string
	}{
		{"dev CLI, default home", "", def, nil},
		{"dev CLI, default home, trailing slash", "", def + "/", nil},
		{"dev CLI, CODE_FOUNDRY_HOME elsewhere", "", "/tmp/x/app", skip},
		{"dev CLI, CODE_FOUNDRY_APP_DIR elsewhere", "", "/Users/u/apps/cf", skip},
		{"installed CLI, default install", def, def, skip},
		{"installed CLI, side install", "/tmp/x/app", "/tmp/x/app", skip},
	}
	for _, tt := range tests {
		if got := installerShellArgs(tt.appDir, tt.target, def); !slices.Equal(got, tt.want) {
			t.Errorf("%s: %v, want %v", tt.name, got, tt.want)
		}
	}
}

// `code-foundry update` looks for a release and installs it with the gh of advanced.gh_path.
func TestReleaseToolsRunTheConfiguredGh(t *testing.T) {
	home := t.TempDir()
	t.Setenv("CODE_FOUNDRY_HOME", home)
	gh := filepath.Join(home, "gh")
	if err := os.WriteFile(gh, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, settings.FileName), []byte("[advanced]\ngh_path = \""+gh+"\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	src, inst, err := releaseTools("o/r", "")
	if err != nil {
		t.Fatal(err)
	}
	if got := src.(*update.GhSource).Gh; got != gh || inst.Gh != gh {
		t.Errorf("source runs %q, installer %q, want %q", got, inst.Gh, gh)
	}
}

// failedDownloadWatch is a daemon whose app.status watch fails with code.
type failedDownloadWatch struct {
	codefoundryv1connect.UnimplementedCommandServiceHandler
	code string
}

func (f failedDownloadWatch) Watch(_ context.Context, _ *connect.Request[v1.WatchCommandRequest], stream *connect.ServerStream[v1.WatchCommandResponse]) error {
	return stream.Send(&v1.WatchCommandResponse{Error: "the updater is away", Code: f.code})
}

// A failed watch of the download keeps its code, as --watch does, so that --json names why.
func TestFollowDownloadKeepsTheCode(t *testing.T) {
	for _, code := range []string{"unavailable", ""} {
		_, h := codefoundryv1connect.NewCommandServiceHandler(failedDownloadWatch{code: code})
		srv := httptest.NewUnstartedServer(h)
		srv.EnableHTTP2 = true
		srv.StartTLS()
		c := &client.Client{Command: codefoundryv1connect.NewCommandServiceClient(srv.Client(), srv.URL)}
		cl, _, _ := newTestCLI()
		_, err := cl.followDownload(t.Context(), c)
		srv.Close()
		var f *failure
		want := pageapi.ErrorCode(cmp.Or(code, "failed"))
		if !errors.As(err, &f) || f.code != want || f.msg != "watch the download: the updater is away" {
			t.Errorf("code %q: %v, want a failure %s", code, err, want)
		}
	}
}
