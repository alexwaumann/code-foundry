package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// cliPresenter runs a daemon command the CLI shows its own way, after the generated
// verb has parsed and validated its flags. The command itself still comes from the
// registry (name, args, help); only the presentation differs, like the GUI's presenters
// (gui/frontend/src/keys/bindings.ts).
type cliPresenter func(ctx context.Context, cl *cli, c *client.Client, uctx *v1.UiContext, vals map[string]string, asJSON bool) error

// cliPresenters maps command names to their CLI presentation.
var cliPresenters = map[string]cliPresenter{
	// project.add --repo streams ProjectService.Clone so the clone's progress shows as it runs;
	// Invoke would only answer once it is done.
	"project.add": presentClone,
	// search.start follows search.list so the run's steps and hits show as they come
	// (search.go).
	"search.start": presentAgentSearch,
}

// presents says whether the presenter of name shows this call: search.start --wait=false
// answers with the running search at once, as Invoke does, and project.add clones only with a
// repository alone (with a folder too the daemon refuses it). A call with ask or pick is never
// presented here (runRegistry): project.add --ask --repo opens the dialog on that repository.
func presents(name string, vals map[string]string) bool {
	switch name {
	case "search.start":
		return vals["wait"] != "false"
	case "project.add":
		return vals["repo"] != "" && vals["path"] == ""
	}
	return true
}

// presentClone clones vals["repo"] (owner/repo or an https://github.com URL), printing
// gh's progress to stderr and the result to stdout.
func presentClone(ctx context.Context, cl *cli, c *client.Client, _ *v1.UiContext, vals map[string]string, asJSON bool) error {
	const name = "project.add"
	owner, repoName, err := gh.ParseRepoRef(vals["repo"])
	if err != nil {
		f := cl.failedWith(name, pageapi.Invalid, strings.TrimPrefix(err.Error(), "invalid argument: "))
		fmt.Fprintf(cl.stderr, "Run `code-foundry help %s` for usage.\n", name)
		return f
	}
	failed := func(err error) error {
		if ctx.Err() != nil {
			// The daemon's clone follows the stream: it stops, and removes what it had
			// cloned (internal/store/clone).
			return cl.failedWith(name, pageapi.Cancelled, "stopped here; the clone stops with it and removes what it had cloned, unless it was done already")
		}
		return cl.invokeFailed(name, err)
	}
	stream, err := c.Project.Clone(ctx, connect.NewRequest(&v1.CloneProjectRequest{Owner: owner, Name: repoName}))
	if err != nil {
		return failed(err)
	}
	defer func() { _ = stream.Close() }()
	out := progressPrinter{w: cl.stderr, live: cl.interactive != nil && cl.interactive()}
	var project *v1.Project
	for stream.Receive() {
		switch ev := stream.Msg().GetEvent().(type) {
		case *v1.CloneProjectEvent_Progress:
			out.print(ev.Progress.GetLine(), ev.Progress.GetTransient())
		case *v1.CloneProjectEvent_Project:
			project = ev.Project
		}
	}
	out.end()
	if err := stream.Err(); err != nil {
		return failed(err)
	}
	if project == nil {
		return errors.New(name + ": the clone ended without a project")
	}
	if asJSON {
		// The project as project.list has it, the record that project.add declares.
		js, err := command.Result{JSON: publicrecord.Project(project)}.EncodeJSON()
		if err != nil {
			return fmt.Errorf("encode result: %w", err)
		}
		fmt.Fprintln(cl.stdout, js)
		return nil
	}
	fmt.Fprintf(cl.stdout, "cloned %s into %s (%s)\n", project.GetName(), project.GetPath(), project.GetId())
	return nil
}

// progressPrinter writes clone progress. On a terminal (live) a transient line is
// redrawn in place; elsewhere transient lines are skipped, so logs get only final
// lines.
type progressPrinter struct {
	w    io.Writer
	live bool
	open bool // a transient line is on screen without its newline
}

func (p *progressPrinter) print(line string, transient bool) {
	switch {
	case transient && !p.live:
		return
	case transient:
		fmt.Fprintf(p.w, "\r%s\x1b[K", line)
		p.open = true
	case p.open:
		fmt.Fprintf(p.w, "\r%s\x1b[K\n", line)
		p.open = false
	default:
		fmt.Fprintln(p.w, line)
	}
}

// end finishes a transient line left on screen.
func (p *progressPrinter) end() {
	if p.open {
		fmt.Fprintln(p.w)
		p.open = false
	}
}
