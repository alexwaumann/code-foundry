package main

import (
	"context"
	"fmt"

	"github.com/alexwaumann/code-foundry/internal/appwindow"
)

// runGUI is `code-foundry gui`: starts the GUI executable installed next to this CLI, else, for a
// repo CLI, the dev build (appwindow.Start). The GUI starts the daemon; `app open` does the same
// through a daemon that runs.
func runGUI(_ context.Context, cl *cli, args []string) error {
	fs := cl.newFlagSet("gui")
	if err := cl.parseFlags(fs, args); err != nil {
		return quietHelp(err)
	}
	bin, pid, err := appwindow.Start()
	if err != nil {
		return err
	}
	fmt.Fprintf(cl.stdout, "started %s (pid %d)\n", bin, pid)
	return nil
}
