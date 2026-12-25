package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// pingOnly answers Ping as a daemon of version would.
type pingOnly struct {
	codefoundryv1connect.UnimplementedHealthServiceHandler
	version string
}

func (p pingOnly) Ping(context.Context, *connect.Request[v1.PingRequest]) (*connect.Response[v1.PingResponse], error) {
	return connect.NewResponse(&v1.PingResponse{Pid: 42, Version: p.version}), nil
}

// daemonWith serves reg's commands and a Ping of version, as a daemon whose names are reg's.
func daemonWith(t *testing.T, reg *command.Registry, version string) *client.Client {
	t.Helper()
	mux := http.NewServeMux()
	mux.Handle(codefoundryv1connect.NewCommandServiceHandler(api.NewCommand(reg)))
	mux.Handle(codefoundryv1connect.NewHealthServiceHandler(pingOnly{version: version}))
	srv := httptest.NewUnstartedServer(mux)
	srv.EnableHTTP2 = true
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return &client.Client{
		Command: codefoundryv1connect.NewCommandServiceClient(srv.Client(), srv.URL),
		Health:  codefoundryv1connect.NewHealthServiceClient(srv.Client(), srv.URL),
	}
}

// failingAppStatus is a daemon that has app.status, which fails.
func failingAppStatus(t *testing.T) *command.Registry {
	t.Helper()
	reg := command.NewRegistry()
	if err := reg.Register(command.Command{Name: "app.status", Title: "Status", Category: "App", ReadOnly: true,
		Args: []command.ArgSpec{{Name: "fresh", Type: command.Bool}},
		Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
			return command.Result{}, command.Failed(errors.New("the updater is away"))
		}}); err != nil {
		t.Fatal(err)
	}
	return reg
}

// A daemon from before app.status still runs after a newer command line is installed: status
// takes the version from its ping. Any other failure of app.status stays an error.
func TestStatusOfAnOlderDaemon(t *testing.T) {
	t.Setenv("CODE_FOUNDRY_HOME", t.TempDir())
	tests := []struct {
		name    string
		reg     *command.Registry
		want    string // what it prints, or its error
		failing bool
	}{
		{name: "no app.status", reg: command.NewRegistry(), want: "version    v0.29.0"},
		{name: "app.status fails", reg: failingAppStatus(t), want: "daemon version: ", failing: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c := daemonWith(t, tt.reg, "v0.29.0")
			cl, stdout, _ := newTestCLI()
			cl.connect = func(context.Context) (*client.Client, error) { return c, nil }
			err := runStatus(context.Background(), cl, nil)
			if got := errText(err) + stdout.String(); (err != nil) != tt.failing || !strings.Contains(got, tt.want) {
				t.Errorf("status: %q (err %v), want containing %q", got, err, tt.want)
			}
		})
	}
}

// update against a daemon from before app.status installs directly, and says why. Any other
// failure of app.status stays an error.
func TestUpdateAgainstAnOlderDaemon(t *testing.T) {
	tests := []struct {
		name    string
		reg     *command.Registry
		want    string // the reason to install directly, or the error
		failing bool
	}{
		{name: "no app.status", reg: command.NewRegistry(), want: "the running daemon is an older one"},
		{name: "app.status fails", reg: failingAppStatus(t), want: "check latest release: ", failing: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c := daemonWith(t, tt.reg, "v0.29.0")
			cl, _, _ := newTestCLI()
			why, err := cl.updateViaDaemon(context.Background(), c, "", "", false)
			if got := errText(err) + why; (err != nil) != tt.failing || !strings.Contains(got, tt.want) {
				t.Errorf("update: %q (err %v), want containing %q", got, err, tt.want)
			}
		})
	}
}

func errText(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}
