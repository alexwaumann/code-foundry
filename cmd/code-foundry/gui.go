package main

import (
	"context"
	"fmt"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/appwindow"
	"github.com/alexwaumann/code-foundry/internal/paths"
)

// runGUI is `code-foundry gui`: starts the GUI executable installed next to this CLI, else, for a
// repo CLI, the dev build (appwindow.Start). The GUI starts the daemon; `app open` does the same
// through a daemon that runs. In a thread a daemon that runs opens it, so that the window is
// not one of the thread's processes; started here, it leaves out the thread's environment.
func runGUI(ctx context.Context, cl *cli, args []string) error {
	fs := cl.newFlagSet("gui")
	if err := cl.parseFlags(fs, args); err != nil {
		return quietHelp(err)
	}
	if inThread(cl.getenv) {
		pid, err := cl.localDaemon().Runs(ctx)
		if err != nil {
			return unreachable(err)
		}
		if pid != 0 {
			return cl.runRegistry(ctx, []string{"app.open"})
		}
	}
	bin, pid, err := appwindow.Start()
	if err != nil {
		return err
	}
	fmt.Fprintf(cl.stdout, "started %s (pid %d)\n", bin, pid)
	return nil
}

// inThread reports whether the environment is a thread's processes' (paths.ThreadVars).
func inThread(getenv func(string) string) bool {
	if getenv == nil {
		return false
	}
	return slices.ContainsFunc(paths.ThreadVars, func(k string) bool { return getenv(k) != "" })
}
