package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"io"
	"os"
	"strconv"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/shot"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// cliFollower keeps printing a plugin's log after a command succeeded (its result is
// printed first): plugin logs --follow, and plugin install of a folder that it enables, which
// follows by default when run from a terminal (--follow=false: do not; an agent's CLI never
// follows unasked).
// The command still comes from the registry; only the CLI streams
// (PluginService.FollowLogs), because a command's Result is one-shot.
type cliFollower struct {
	// onTerminal: follow without --follow when stdin and stderr are a terminal.
	onTerminal bool
	// target names the plugin and how many earlier lines to print first.
	target func(vals map[string]string, res *v1.InvokeCommandResponse) (name string, lines int32, ok bool)
	// follow, when set, replaces following the plugin's log (plugin check --watch).
	follow func(ctx context.Context, cl *cli, c *client.Client, res *v1.InvokeCommandResponse) error
	// flag is the flag that asks to follow ("" is follow): only it, so plugin install's
	// --watch (the daemon's watch) does not stream.
	flag string
}

var cliFollowers = map[string]cliFollower{
	"plugin.logs": {target: func(vals map[string]string, _ *v1.InvokeCommandResponse) (string, int32, bool) {
		n, err := strconv.Atoi(vals["limit"])
		if err != nil {
			n = 200
		}
		return vals["plugin"], int32(n), true
	}},
	"plugin.check": {
		target: func(_ map[string]string, _ *v1.InvokeCommandResponse) (string, int32, bool) { return "", 0, true },
		follow: watchSurface,
		flag:   "watch",
	},
	"plugin.install": {onTerminal: true, target: func(vals map[string]string, res *v1.InvokeCommandResponse) (string, int32, bool) {
		// Only a folder that it enabled runs: an install from a registry stays off.
		ref := vals["ref"]
		folder := strings.HasPrefix(ref, "/") || strings.HasPrefix(ref, "~")
		if !folder || vals["enable"] != "true" && vals["watch"] == "" && vals["build"] == "" {
			return "", 0, false
		}
		var got pageapi.PluginInstalled
		if err := json.Unmarshal([]byte(res.GetResultJson()), &got); err != nil || got.Plugin.Name == "" {
			return "", 0, false
		}
		return got.Plugin.Name, 20, true
	}},
}

// flagName is the follower's flag: --follow; plugin check: --watch.
func (f cliFollower) flagName() string { return cmp.Or(f.flag, "follow") }

// asked: the follower's flag as it was given (on), and whether it was.
func (f cliFollower) asked(flags []*argFlag) (on, given bool) {
	for _, a := range flags {
		if a.spec.GetName() == f.flagName() && a.set {
			b, err := strconv.ParseBool(a.value)
			return err == nil && b, true
		}
	}
	return false, false
}

// wantsFollow: the follower's flag given (true), or not given and the follower follows on
// a terminal and this is one.
func (cl *cli) wantsFollow(f cliFollower, flags []*argFlag) bool {
	if on, given := f.asked(flags); given {
		return on
	}
	return f.onTerminal && cl.interactive != nil && cl.interactive()
}

// refuseFollowJSON refuses --json with a follower's flag, before the command runs: what
// follows is text, and --json is the one value that the command declares.
func (cl *cli) refuseFollowJSON(name string, flags []*argFlag) error {
	f, ok := cliFollowers[name]
	if !ok {
		return nil
	}
	if on, _ := f.asked(flags); !on {
		return nil
	}
	return cl.failedWith(name, pageapi.Invalid,
		fmt.Sprintf("--%s prints text as it comes, so it does not go with --json: leave one of them out", f.flagName()))
}

// watchSurface prints a surface instance's updates (PageService.Open) until
// ctx ends: plugin check --watch, after the first view was printed.
func watchSurface(ctx context.Context, cl *cli, c *client.Client, res *v1.InvokeCommandResponse) error {
	var got command.PluginSurface
	if err := json.Unmarshal([]byte(res.GetResultJson()), &got); err != nil || got.Instance == "" {
		return fmt.Errorf("plugin.check: no instance to watch")
	}
	inst := got.Instance
	stream, err := c.Page.Open(ctx, connect.NewRequest(&v1.OpenPageRequest{Page: &v1.OpenPageRequest_Plugin{Plugin: &v1.SurfaceRef{Instance: inst}}}))
	if err != nil {
		return cl.invokeFailed("plugin.check", err)
	}
	defer func() { _ = stream.Close() }()
	fmt.Fprintf(cl.stderr, "watching %s (Ctrl-C to stop)\n", inst)
	for stream.Receive() {
		if line := command.FormatSurfaceUpdate(stream.Msg().GetPlugin()); line != "" {
			fmt.Fprintln(cl.stdout, line)
		}
	}
	if err := stream.Err(); err != nil && ctx.Err() == nil {
		return cl.invokeFailed("plugin.check", err)
	}
	return nil
}

// followPluginLog prints name's log, the last lines first, until ctx ends (Ctrl-C).
func (cl *cli) followPluginLog(ctx context.Context, c *client.Client, name string, lines int32) error {
	stream, err := c.Plugin.FollowLogs(ctx, connect.NewRequest(&v1.FollowPluginLogsRequest{Name: name, Lines: lines}))
	if err != nil {
		return cl.invokeFailed("plugin.logs", err)
	}
	defer func() { _ = stream.Close() }()
	fmt.Fprintf(cl.stderr, "following the log of plugin %s (Ctrl-C to stop)\n", name)
	for stream.Receive() {
		fmt.Fprintln(cl.stdout, command.FormatPluginLogLine(stream.Msg()))
	}
	if err := stream.Err(); err != nil && ctx.Err() == nil {
		return cl.invokeFailed("plugin.logs", err)
	}
	return nil
}

// cliAfter runs after a command's result is printed (with --json, before that) and before any
// follower, for a "CLI:" arg the daemon's command does not act on (plugin check --shot), or
// for what is done only once the daemon has answered (a restart). out is where its lines go
// (stderr under --json, so stdout stays one JSON value).
type cliAfter func(ctx context.Context, cl *cli, c *client.Client, uctx *v1.UiContext, vals map[string]string, res *v1.InvokeCommandResponse, out io.Writer) error

var cliAfters = map[string]cliAfter{
	"plugin.check": writeSurfaceShot,
	"daemon.stop":  waitForStop,
	"app.restart":  waitForStop,
}

// writeSurfaceShot is plugin check --shot: a PNG of the instance the command printed,
// from the app (PluginService.ShotSurface), written to the file. The daemon never writes
// it and never starts the app; without one the shot fails with the reason, exit 1, and with
// --json what the surface answered is the failure's data.
func writeSurfaceShot(ctx context.Context, cl *cli, c *client.Client, uctx *v1.UiContext, vals map[string]string, res *v1.InvokeCommandResponse, out io.Writer) error {
	path, design := vals["shot"], vals["design"]
	if path == "" && design == "" {
		return nil
	}
	fail := func(msg string) error { return cl.failedWith("plugin.check", pageapi.Failed, msg) }
	var got command.PluginSurface
	if err := json.Unmarshal([]byte(res.GetResultJson()), &got); err != nil || got.Instance == "" {
		return fail("no screenshot: no surface instance in the result")
	}
	if got.Version == 0 {
		return fail("no screenshot: the surface sent no view yet")
	}
	take := func(scheme string, width, height int32) (*v1.ShotSurfaceResponse, error) {
		r, err := c.Plugin.ShotSurface(ctx, connect.NewRequest(&v1.ShotSurfaceRequest{
			Ref:        &v1.SurfaceRef{Plugin: vals["plugin"], Surface: vals["view"], Context: uctx},
			Instance:   got.Instance,
			MinVersion: got.Version,
			Width:      width, Height: height, Scheme: scheme,
		}))
		if err != nil {
			return nil, err
		}
		return r.Msg, nil
	}
	if design != "" {
		if err := writeDesign(design, take, out); err != nil {
			return fail("design check: " + err.Error())
		}
		return nil
	}
	width, _ := strconv.Atoi(vals["width"])
	height, _ := strconv.Atoi(vals["height"])
	m, err := take("", int32(width), int32(height))
	if err != nil {
		if ce := (*connect.Error)(nil); errors.As(err, &ce) {
			return cl.failedWith("plugin.check", errorCode(ce), ce.Message())
		}
		return fail("no screenshot: " + err.Error())
	}
	if err := os.WriteFile(path, m.GetPng(), 0o644); err != nil {
		return fail(fmt.Sprintf("no screenshot: %v", err))
	}
	fmt.Fprintln(out, shotSummary(path, m))
	return nil
}

// shotSummary is the line --shot prints: the file, its size, and what to pass when the
// view is taller than the viewport.
func shotSummary(path string, m *v1.ShotSurfaceResponse) string {
	line := fmt.Sprintf("screenshot: %s (%d by %d CSS px", path, m.GetWidth(), m.GetHeight())
	if cfg, err := png.DecodeConfig(bytes.NewReader(m.GetPng())); err == nil {
		line += fmt.Sprintf(", %d by %d px", cfg.Width, cfg.Height)
	}
	line += ")"
	switch tall := m.GetContentHeight(); {
	case tall <= m.GetHeight():
	case tall <= shot.MaxHeight:
		line += fmt.Sprintf("\nthe view is %d px tall: pass --height %d", tall, tall)
	default:
		line += fmt.Sprintf("\nthe view is %d px tall; the shot shows the top %d px (--height is at most %d)", tall, m.GetHeight(), shot.MaxHeight)
	}
	return line
}
