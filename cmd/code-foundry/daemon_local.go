package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"

	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/paths"
)

// daemonLocal is daemon.start, and daemon.stop with no daemon there: the CLI does them itself,
// since no daemon is there to ask ("daemon start" and "daemon.start" alike). It returns false
// for any other call.
func daemonLocal(args []string) (run func(context.Context, *cli, []string) error, rest []string, ok bool) {
	name, rest := args[0], args[1:]
	if name == "daemon" && len(rest) > 0 && isWord(rest[0]) {
		name, rest = "daemon."+rest[0], rest[1:]
	}
	switch name {
	case "daemon.start":
		return runDaemonStart, rest, true
	case "daemon.stop":
		return runDaemonStop, rest, true
	}
	return nil, nil, false
}

// localDaemon is what daemon.start and daemon.stop do without the daemon's registry. Tests
// replace it.
type localDaemon interface {
	// Runs is the pid of the daemon that answers, or 0 for none. It starts none.
	Runs(ctx context.Context) int
	// Start starts the daemon, also one that daemon.stop left off, and returns its pid.
	Start(ctx context.Context) (int, error)
	// MarkStopped leaves the daemon off: no client starts it by itself.
	MarkStopped() error
}

// home is the daemon of $CODE_FOUNDRY_HOME, or the one a thread's environment names.
type home struct{ getenv func(string) string }

func (h home) connect(ctx context.Context, edit func(*client.ConnectOptions)) (*client.Client, error) {
	p, err := paths.Resolve()
	if err != nil {
		return nil, err
	}
	getenv := h.getenv
	if getenv == nil {
		getenv = os.Getenv
	}
	opts, err := connectOptions(getenv)
	if err != nil {
		return nil, err
	}
	edit(&opts)
	return client.Connect(ctx, p, opts)
}

func (h home) Runs(ctx context.Context) int {
	c, err := h.connect(ctx, func(o *client.ConnectOptions) { o.NoAutoStart = true })
	if err != nil {
		return 0
	}
	ping, err := c.Ping(ctx)
	if err != nil {
		return 0
	}
	return int(ping.GetPid())
}

func (h home) Start(ctx context.Context) (int, error) {
	c, err := h.connect(ctx, func(o *client.ConnectOptions) { o.Start = true })
	if err != nil {
		return 0, err
	}
	ping, err := c.Ping(ctx)
	if err != nil {
		return 0, err
	}
	return int(ping.GetPid()), nil
}

func (h home) MarkStopped() error {
	p, err := paths.Resolve()
	if err != nil {
		return err
	}
	return client.MarkStopped(p)
}

func (cl *cli) localDaemon() localDaemon {
	if cl.local != nil {
		return cl.local
	}
	return home{getenv: cl.getenv}
}

// runDaemonStart is daemon.start: the daemon, started now or running already.
func runDaemonStart(ctx context.Context, cl *cli, args []string) error {
	fs := cl.newFlagSet("daemon.start")
	fs.BoolVar(&cl.asJSON, "json", false, "print the structured result as JSON")
	if err := cl.parseFlags(fs, args); err != nil {
		return quietHelp(err)
	}
	d := cl.localDaemon()
	res := command.DaemonStarted{PID: d.Runs(ctx)}
	msg := fmt.Sprintf("the daemon runs already (pid %d)", res.PID)
	if res.PID == 0 {
		pid, err := d.Start(ctx)
		if err != nil {
			return unreachable(err)
		}
		res = command.DaemonStarted{PID: pid, Started: true}
		msg = fmt.Sprintf("started the daemon (pid %d)", pid)
	}
	return cl.localResult(msg, res)
}

// runDaemonStop is daemon.stop. A daemon that runs stops itself, and asks first; with none, the
// CLI leaves it off.
func runDaemonStop(ctx context.Context, cl *cli, args []string) error {
	d := cl.localDaemon()
	if d.Runs(ctx) != 0 {
		return cl.runRegistry(ctx, append([]string{"daemon.stop"}, args...))
	}
	fs := cl.newFlagSet("daemon.stop")
	fs.BoolVar(&cl.asJSON, "json", false, "print the structured result as JSON")
	fs.Bool("yes", false, "do not ask for confirmation")
	if err := cl.parseFlags(fs, args); err != nil {
		return quietHelp(err)
	}
	if err := d.MarkStopped(); err != nil {
		return err
	}
	return cl.localResult("no daemon runs; it stays off until `code-foundry daemon start` starts it", command.DaemonStopped{})
}

// localResult prints what a local verb did: its JSON with --json, else msg.
func (cl *cli) localResult(msg string, js any) error {
	if !cl.asJSON {
		fmt.Fprintln(cl.stdout, msg)
		return nil
	}
	b, err := json.Marshal(js)
	if err != nil {
		return errors.Join(errors.New("encode the result"), err)
	}
	fmt.Fprintln(cl.stdout, string(b))
	return nil
}
