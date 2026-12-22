// Command sweep runs main's whole suite on this Mac after every merge, and acts on the
// result (docs/notes/local-sweep.md):
//
//	sweep tick       what the launchd agent runs every two minutes: when origin/<branch>
//	                 has moved since the last sweep, run `make check` on its newest commit
//	                 (every phase, no cached test results) in a clone of its own and post
//	                 the result as a commit status. On red, open or comment on the one
//	                 main-red issue; on green, close it and start the tip release. Either
//	                 way, tell the coordinator thread in T3 Code of every red sweep and of
//	                 the green one that ends a red stretch. Every tick also looks at the
//	                 newest green commit's tip release until it has ended, and starts it
//	                 again, a few times at most, when GitHub had no runner for it.
//	sweep run        the same, now, even when the newest commit was swept already.
//	sweep status     the paths, the last sweep, the tip release and the coordinator.
//	sweep install    write the launchd agent for this configuration, load it, and make
//	                 the coordinator if there is none.
//	sweep uninstall  unload and remove the agent.
//
// Nothing here holds a secret: gh's own login posts the statuses and the issue, and T3
// Code's CLI starts the agents.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"
)

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

const usage = `usage: sweep tick|run|status|install|uninstall [flags]
  -h after a verb lists its flags`

func run(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, usage)
		return 2
	}
	verb := args[0]
	fs := flag.NewFlagSet("sweep "+verb, flag.ContinueOnError)
	fs.SetOutput(stderr)
	cfg := defaults()
	cfg.register(fs)
	if err := fs.Parse(args[1:]); err != nil {
		return 2
	}
	if err := cfg.resolve(); err != nil {
		fmt.Fprintln(stderr, "sweep:", err)
		return 2
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	defer stop()
	s := &sweeper{cfg: cfg, x: execRunner{}, out: stdout}
	var err error
	switch verb {
	case "tick":
		err = s.tick(ctx, false)
	case "run":
		err = s.tick(ctx, true)
	case "status":
		err = s.show()
	case "install":
		// The coordinator first: once loaded, the agent's first tick holds the lock.
		if cfg.Agents {
			err = s.ensureCoordinator(ctx)
		}
		if err == nil {
			err = install(ctx, cfg, s.x, stdout)
		}
	case "uninstall":
		err = uninstall(ctx, cfg, s.x, stdout)
	default:
		fmt.Fprintln(stderr, usage)
		return 2
	}
	if errors.Is(err, errBusy) {
		fmt.Fprintln(stdout, "sweep: another sweep of this branch is running")
		return 0
	}
	if err != nil {
		fmt.Fprintln(stderr, "sweep:", err)
		return 1
	}
	return 0
}
