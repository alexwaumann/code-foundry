package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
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
	// Runs is the pid of the daemon that answers, 0 only when none runs for certain (its lock
	// is free), or an error when that cannot be told: a daemon holds the lock and does not
	// answer (*client.HungError), or in a thread the endpoint does not answer. It starts none.
	Runs(ctx context.Context) (int, error)
	// Start starts the daemon, also one that daemon.stop left off, and returns its pid.
	Start(ctx context.Context) (int, error)
	// MarkStopped leaves the daemon off: no client starts it by itself.
	MarkStopped() error
}

// home is the daemon of $CODE_FOUNDRY_HOME, or the one a thread's environment names.
type home struct{ getenv func(string) string }

// options are the connect options of the environment: a thread's endpoint, or the socket.
func (h home) options() (client.ConnectOptions, error) {
	getenv := h.getenv
	if getenv == nil {
		getenv = os.Getenv
	}
	return connectOptions(getenv)
}

func (h home) connect(ctx context.Context, edit func(*client.ConnectOptions)) (*client.Client, error) {
	p, err := paths.Resolve()
	if err != nil {
		return nil, err
	}
	opts, err := h.options()
	if err != nil {
		return nil, err
	}
	edit(&opts)
	return client.Connect(ctx, p, opts)
}

func (h home) Runs(ctx context.Context) (int, error) {
	p, err := paths.Resolve()
	if err != nil {
		return 0, err
	}
	opts, err := h.options()
	if err != nil {
		return 0, err
	}
	opts.NoAutoStart = true
	c, err := client.Connect(ctx, p, opts)
	if err == nil {
		var ping *v1.PingResponse
		if ping, err = c.Ping(ctx); err == nil {
			return int(ping.GetPid()), nil
		}
	}
	if opts.Endpoint != nil || ctx.Err() != nil {
		// A thread's endpoint names a daemon that runs: one that does not answer is not none.
		return 0, err
	}
	// No answer within the probe says nothing of a daemon that is stopped or busy: the lock does.
	pid, held, lerr := client.LockHolder(p)
	switch {
	case lerr != nil:
		return 0, errors.Join(err, lerr)
	case held:
		return 0, &client.HungError{PID: pid, Lock: p.Lock()}
	}
	return 0, nil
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
	pid, err := d.Runs(ctx)
	var hung *client.HungError
	if err != nil && !errors.As(err, &hung) {
		return unreachable(err)
	}
	res := command.DaemonStarted{PID: pid}
	msg := fmt.Sprintf("the daemon runs already (pid %d)", res.PID)
	if res.PID == 0 {
		// One that holds the lock and does not answer may be shutting down: the start waits for
		// its lock, and fails when it is hung. If it answers after all, it was not started now.
		pid, err := d.Start(ctx)
		if err != nil {
			return unreachable(err)
		}
		res = command.DaemonStarted{PID: pid, Started: hung == nil || pid != hung.PID}
		msg = fmt.Sprintf("started the daemon (pid %d)", pid)
		if !res.Started {
			msg = fmt.Sprintf("the daemon runs already (pid %d); it did not answer at first", pid)
		}
	}
	return cl.localResult(msg, res)
}

// runDaemonStop is daemon.stop. A daemon that runs stops itself, and asks first; with none for
// certain, the CLI leaves it off. One that holds the lock and does not answer is an error, and
// nothing is written: a mark beside a daemon that goes on would keep the next one off.
func runDaemonStop(ctx context.Context, cl *cli, args []string) error {
	d := cl.localDaemon()
	pid, err := d.Runs(ctx)
	if err != nil {
		return unreachable(err)
	}
	if pid != 0 {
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
	return cl.localResult("no daemon runs; it stays off until `code-foundry daemon start` starts it", pageapi.DaemonStopped{})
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
