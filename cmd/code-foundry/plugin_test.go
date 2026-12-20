package main

import (
	"context"
	"errors"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
)

// followed serves the commands a follower has, each of which answers with {}.
type followed struct {
	codefoundryv1connect.UnimplementedCommandServiceHandler
	invoked int
}

func (*followed) List(context.Context, *connect.Request[v1.ListCommandsRequest]) (*connect.Response[v1.ListCommandsResponse], error) {
	str, flag := v1.ArgType_ARG_TYPE_STRING, v1.ArgType_ARG_TYPE_BOOL
	name := &v1.ArgSpec{Name: "name", Type: str, Positional: true}
	follow, watch := &v1.ArgSpec{Name: "follow", Type: flag}, &v1.ArgSpec{Name: "watch", Type: flag}
	return connect.NewResponse(&v1.ListCommandsResponse{Commands: []*v1.Command{
		{Name: "plugin.logs", Available: true, Args: []*v1.ArgSpec{name, follow}},
		{Name: "plugin.surface", Available: true, Args: []*v1.ArgSpec{name, watch}},
		{Name: "plugin.dev", Available: true, Args: []*v1.ArgSpec{name, follow, watch}},
	}}), nil
}

func (f *followed) Invoke(context.Context, *connect.Request[v1.InvokeCommandRequest]) (*connect.Response[v1.InvokeCommandResponse], error) {
	f.invoked++
	return connect.NewResponse(&v1.InvokeCommandResponse{ResultJson: "{}"}), nil
}

// What goes on printing is text, so --json with it is refused before anything runs. A
// follow nobody asked for (plugin dev on a terminal) just gives way to --json.
func TestFollowRefusesJSON(t *testing.T) {
	for _, tt := range []struct {
		args    []string
		refused string
	}{
		{[]string{"plugin", "logs", "hello", "--follow", "--json"}, "code-foundry plugin.logs: --follow prints text as it comes, so it does not go with --json: leave one of them out\n"},
		{[]string{"plugin", "dev", "hello", "--follow", "--json"}, "code-foundry plugin.dev: --follow prints text as it comes, so it does not go with --json: leave one of them out\n"},
		{[]string{"plugin", "surface", "hello", "--watch", "--json"}, "code-foundry plugin.surface: --watch prints text as it comes, so it does not go with --json: leave one of them out\n"},
		{[]string{"plugin", "logs", "hello", "--follow=false", "--json"}, ""},
		{[]string{"plugin", "dev", "hello", "--watch", "--json"}, ""},
	} {
		f := &followed{}
		cl, stdout, stderr := fakeCommandCLI(t, f)
		cl.interactive = func() bool { return true }
		err := cl.dispatch(t.Context(), tt.args)
		if tt.refused != "" {
			if !errors.Is(err, errUsage) || stderr.String() != tt.refused || stdout.String() != "" || f.invoked != 0 {
				t.Errorf("%v: err %v, %d invokes, stdout %q, stderr %q", tt.args, err, f.invoked, stdout.String(), stderr.String())
			}
			continue
		}
		if err != nil || stdout.String() != "{}\n" {
			t.Errorf("%v: err %v, stdout %q", tt.args, err, stdout.String())
		}
	}
}

// Only a follower's own flag follows: plugin dev --watch is the daemon's watch, and
// plugin surface --watch streams the surface.
func TestWantsFollow(t *testing.T) {
	flag := func(name, value string) *argFlag {
		return &argFlag{spec: &v1.ArgSpec{Name: name}, value: value, set: true}
	}
	tests := []struct {
		name        string
		cmd         string
		flags       []*argFlag
		interactive bool
		want        bool
	}{
		{"dev --watch from an agent", "plugin.dev", []*argFlag{flag("watch", "true")}, false, false},
		{"dev --watch --follow=false on a terminal", "plugin.dev", []*argFlag{flag("watch", "true"), flag("follow", "false")}, true, false},
		{"dev --watch on a terminal", "plugin.dev", []*argFlag{flag("watch", "true")}, true, true},
		{"dev --follow", "plugin.dev", []*argFlag{flag("follow", "true")}, false, true},
		{"logs --follow", "plugin.logs", []*argFlag{flag("follow", "true")}, false, true},
		{"surface --watch", "plugin.surface", []*argFlag{flag("watch", "true")}, false, true},
		{"surface --watch=false", "plugin.surface", []*argFlag{flag("watch", "false")}, true, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			cl := &cli{interactive: func() bool { return tt.interactive }}
			if got := cl.wantsFollow(cliFollowers[tt.cmd], tt.flags); got != tt.want {
				t.Errorf("wantsFollow = %v, want %v", got, tt.want)
			}
		})
	}
}
