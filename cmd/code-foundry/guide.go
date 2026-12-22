package main

import (
	"context"
	"errors"
	"flag"

	"github.com/alexwaumann/code-foundry/internal/guide"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// runGuide is the guide verb: a Markdown guide for an agent running inside a thread
// (the code-foundry-orchestrate skill every thread gets points at it). It
// is documentation, like --help, so a local verb rather than a registry command, and it
// is generated from CommandService.List (the palette's source) at every run, so it
// never drifts from the commands; internal/guide renders it. See docs/notes/agents-5-cli.md.
//
// `code-foundry guide` is the intro, the conventions and the command index; `code-foundry
// guide <topic>` prints one category in full, thread among them
// (docs/notes/guide-command-index.md).
func runGuide(ctx context.Context, cl *cli, args []string) error {
	fs := cl.newFlagSet("guide")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return saidUsage(err.Error())
	}
	if fs.NArg() > 1 {
		return cl.strayArgs(fs, fs.Args()[1:], " (one topic at most)")
	}
	c, err := cl.daemon(ctx)
	if err != nil {
		return err
	}
	cmds, err := c.ListCommands(ctx, nil, true)
	if err != nil {
		return err
	}
	if fs.NArg() == 1 {
		if err := guide.WriteTopic(cl.stdout, cmds, fs.Arg(0)); err != nil {
			return cl.failedWith("guide", pageapi.Invalid, err.Error())
		}
		return nil
	}
	guide.Write(cl.stdout, cmds, cl.threadEnv())
	return nil
}
