package main

import (
	"context"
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
	name, ref := &v1.ArgSpec{Name: "plugin", Type: str, Positional: true}, &v1.ArgSpec{Name: "ref", Type: str, Positional: true}
	follow, watch := &v1.ArgSpec{Name: "follow", Type: flag}, &v1.ArgSpec{Name: "watch", Type: flag}
	return connect.NewResponse(&v1.ListCommandsResponse{Commands: []*v1.Command{
		{Name: "plugin.logs", Available: true, Args: []*v1.ArgSpec{name, follow}},
		{Name: "plugin.check", Available: true, Args: []*v1.ArgSpec{name, watch}},
		{Name: "plugin.install", Available: true, Args: []*v1.ArgSpec{ref, follow, watch}},
	}}), nil
}

func (f *followed) Invoke(context.Context, *connect.Request[v1.InvokeCommandRequest]) (*connect.Response[v1.InvokeCommandResponse], error) {
	f.invoked++
	return connect.NewResponse(&v1.InvokeCommandResponse{ResultJson: "{}"}), nil
}

// What goes on printing is text, so --json with it is refused before anything runs. A
// follow nobody asked for (plugin install of a folder on a terminal) just gives way to --json.
func TestFollowRefusesJSON(t *testing.T) {
	for _, tt := range []struct {
		args    []string
		refused string
	}{
		{[]string{"plugin", "logs", "hello", "--follow", "--json"}, "code-foundry plugin.logs: --follow prints text as it comes, so it does not go with --json: leave one of them out\n"},
		{[]string{"plugin", "install", "/src/hello", "--follow", "--json"}, "code-foundry plugin.install: --follow prints text as it comes, so it does not go with --json: leave one of them out\n"},
		{[]string{"plugin", "check", "hello", "--watch", "--json"}, "code-foundry plugin.check: --watch prints text as it comes, so it does not go with --json: leave one of them out\n"},
		{[]string{"plugin", "logs", "hello", "--follow=false", "--json"}, ""},
		{[]string{"plugin", "install", "/src/hello", "--watch", "--json"}, ""},
	} {
		f := &followed{}
		cl, stdout, stderr := fakeCommandCLI(t, f)
		cl.interactive = func() bool { return true }
		err := cl.dispatch(t.Context(), tt.args)
		if tt.refused != "" {
			if !ended(err, exits(2)) || stderr.String() != tt.refused || stdout.String() != "" || f.invoked != 0 {
				t.Errorf("%v: err %v, %d invokes, stdout %q, stderr %q", tt.args, err, f.invoked, stdout.String(), stderr.String())
			}
			continue
		}
		if err != nil || stdout.String() != "{}\n" {
			t.Errorf("%v: err %v, stdout %q", tt.args, err, stdout.String())
		}
	}
}

// Only a follower's own flag follows: plugin install --watch is the daemon's watch, and
// plugin check --watch streams the surface.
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
		{"install --watch from an agent", "plugin.install", []*argFlag{flag("watch", "true")}, false, false},
		{"install --watch --follow=false on a terminal", "plugin.install", []*argFlag{flag("watch", "true"), flag("follow", "false")}, true, false},
		{"install --watch on a terminal", "plugin.install", []*argFlag{flag("watch", "true")}, true, true},
		{"install --follow", "plugin.install", []*argFlag{flag("follow", "true")}, false, true},
		{"logs --follow", "plugin.logs", []*argFlag{flag("follow", "true")}, false, true},
		{"check --watch", "plugin.check", []*argFlag{flag("watch", "true")}, false, true},
		{"check --watch=false", "plugin.check", []*argFlag{flag("watch", "false")}, true, false},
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
