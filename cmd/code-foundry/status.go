package main

import (
	"context"
	"fmt"
	"os"
	"text/tabwriter"
	"time"

	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/version"
)

func runStatus(ctx context.Context, cl *cli, args []string) error {
	if err := cl.parseFlags(cl.newFlagSet("status"), args); err != nil {
		return quietHelp(err)
	}
	p, err := paths.Resolve()
	if err != nil {
		return err
	}
	c, err := cl.daemon(ctx)
	if err != nil {
		return err
	}
	ping, err := c.Ping(ctx)
	if err != nil {
		return err
	}
	app, err := cl.appStatusOf(ctx, c, false)
	if unknownName(err, "app.status") {
		// A daemon from before app.status: its ping has the version, without the commit.
		app.Version, err = ping.GetVersion(), nil
	}
	if err != nil {
		return fmt.Errorf("daemon version: %w", err)
	}
	loopback, transport := "unavailable", "unix socket"
	if ep, err := client.ReadEndpoint(p); err == nil {
		loopback = ep.BaseURL
	}
	if ep, ok, err := client.EndpointFromEnv(os.Getenv); ok && err == nil {
		loopback, transport = ep.BaseURL, "loopback ("+client.EnvEndpoint+")"
	}

	w := tabwriter.NewWriter(cl.stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintf(w, "pid\t%d\n", ping.GetPid())
	fmt.Fprintf(w, "version\t%s\n", formatVersion(app.Version, app.Commit))
	fmt.Fprintf(w, "uptime\t%s\n", ping.GetUptime().AsDuration().Round(time.Second))
	fmt.Fprintf(w, "socket\t%s\n", p.Socket())
	fmt.Fprintf(w, "loopback\t%s\n", loopback)
	fmt.Fprintf(w, "transport\t%s\n", transport)
	fmt.Fprintf(w, "home\t%s\n", p.Home())
	return w.Flush()
}

func runVersion(_ context.Context, cl *cli, args []string) error {
	if err := cl.parseFlags(cl.newFlagSet("version"), args); err != nil {
		return quietHelp(err)
	}
	v := version.Get()
	fmt.Fprintf(cl.stdout, "code-foundry %s %s\n", formatVersion(v.Version, v.Commit), v.GoVersion)
	return nil
}

func formatVersion(v, commit string) string {
	commit = version.Info{Commit: commit}.ShortCommit()
	if commit == "" {
		return v
	}
	return v + " (" + commit + ")"
}
