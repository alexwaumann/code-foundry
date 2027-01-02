package command

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A command with the name of a read prints that read (same_read.go), and two flags of the read's
// own come with it, whatever command has the name: --select prints only some of its fields, and
// --watch, where the read can be watched, follows it. Both go by what the command's --json reads,
// with the arguments the command gives it (readOf). The command line streams a watch
// (CommandService.Watch); a page and a plugin read and watch with fields of their own.

const selectDescription = `Only these fields of the result, as dotted paths separated by commas: pullRequest.title,commit.commits.items.sha. A path goes through a list, and one to an object takes it whole`

// selectArg is the argument that Register gives every command with the name of a read.
var selectArg = notForPages(ArgSpec{Name: "select", Type: String, Repeatable: true,
	Description: `Only these fields of --json, printed as JSON: dotted paths separated by commas, such as items.id,items.name. A path goes through a list, and one to an object takes it whole`})

// watchArg is the argument that Register gives every command with the name of a read that can be
// watched.
var watchArg = notForPages(ArgSpec{Name: "watch", Type: Bool,
	Description: `Print it as a line of JSON now and on each change, until interrupted. With --json a line is {"data":…} or {"error":…,"code":…}`})

// readFlags gives cmd the flags of the read of its name, if it has that name.
func readFlags(cmd *Command) {
	has := func(name string) bool {
		return slices.ContainsFunc(cmd.Args, func(a ArgSpec) bool { return a.Name == name })
	}
	if _, err := pageapi.Resource(cmd.Name, false); err == nil && !has(selectArg.Name) {
		cmd.Args, cmd.selects = append(cmd.Args, selectArg), true
	}
	if op, err := pageapi.Resource(cmd.Name, true); err == nil && op.Watch && !has(watchArg.Name) {
		// One with a --watch of its own (action.output follows a run to its end) keeps that.
		cmd.Args, cmd.watches = append(cmd.Args, watchArg), true
	}
}

// readCapture stops a command's Run at its read, and keeps what it was to read (readAs).
type readCapture struct {
	name string
	q    *DataRequest
}

type readCaptureKey struct{}

var errReadCaptured = errors.New("the read was captured")

// captured keeps q in ctx's capture, if it has one for name: the read is not to be made then.
func captured(ctx context.Context, name string, q DataRequest) bool {
	c, _ := ctx.Value(readCaptureKey{}).(*readCapture)
	if c == nil || c.name != name {
		return false
	}
	c.q = &q
	return true
}

// readOf is the read that c's --json is, with args: what its Run asks the data for, so that a
// selection and a watch read what --json does. A command that reads it some other way reads it
// with its arguments as they are (readArgs).
func (r *Registry) readOf(ctx context.Context, c Command, eff Context, args Args) (DataRequest, error) {
	if c.ReadOnly {
		capture := &readCapture{name: c.Name}
		_, err := c.Run(context.WithValue(ctx, readCaptureKey{}, capture), eff, args)
		if capture.q != nil {
			return *capture.q, nil
		}
		if err != nil {
			return DataRequest{}, err
		}
	}
	js, err := json.Marshal(readArgs(c.Args, args))
	if err != nil {
		return DataRequest{}, fmt.Errorf("%s: %w", c.Name, err)
	}
	q := DataRequest{Resource: c.Name, ArgsJSON: string(js)}
	if !eff.FromUser() {
		// As readAs: the user in a window that shows a thread is no thread's agent.
		q.ThreadID, q.By = eff.ActiveThreadID, eff.dataAsker()
	}
	return q, nil
}

// selected is c's read with only the fields that --select names, as text and as --json.
func (r *Registry) selected(ctx context.Context, c Command, eff Context, args Args) (Result, error) {
	r.mu.RLock()
	b := r.data
	r.mu.RUnlock()
	if b == nil {
		return Result{}, Failed(errors.New("the app's data cannot be read here"))
	}
	q, err := r.readOf(ctx, c, eff, args)
	if err != nil {
		return Result{}, err
	}
	q.Select = SelectPaths(args.String(selectArg.Name))
	raw, err := b.ReadData(ctx, q)
	if err != nil {
		return Result{}, err
	}
	var text bytes.Buffer
	if err := json.Indent(&text, raw, "", "  "); err != nil {
		return Result{}, fmt.Errorf("%s: %w", c.Name, err)
	}
	return Result{Message: text.String(), JSON: raw}, nil
}

// WatchRequest is the read that name's --watch follows with the arguments raw, for uctx: what
// Invoke checks before it runs the command, then the read that its --json is (readOf), with the
// fields that --select names. What the read keeps from uctx is the read's to say. A flag that
// only the command line has may stand for arguments of the read (thread.list --all); one that
// changes only what the command prints is refused with --watch, which prints none of it.
func (r *Registry) WatchRequest(ctx context.Context, uctx Context, name string, raw map[string]string) (DataRequest, error) {
	c, ok := r.Get(name)
	switch {
	case !ok:
		if why := r.WhyAbsent(name); why != "" {
			return DataRequest{}, &AbsentError{Name: name, Why: why}
		}
		if why := WhyGone(name); why != "" {
			return DataRequest{}, &RenamedError{Name: name, Why: why}
		}
		return DataRequest{}, fmt.Errorf("%w %q", ErrUnknownCommand, name)
	case !r.mayRun(c.Internal, uctx):
		return DataRequest{}, &AbsentError{Name: name, Why: c.Internal.refusal(name), Internal: true}
	case !c.watches:
		return DataRequest{}, fmt.Errorf("%s: %w", name, InvalidArg(watchArg.Name, "%s has no --watch", name))
	}
	raw = withoutArg(raw, watchArg.Name)
	read := func(raw map[string]string) (DataRequest, Args, error) {
		args, eff, err := r.prepare(ctx, c, uctx, raw, true)
		if err != nil {
			return DataRequest{}, Args{}, err
		}
		q, err := r.readOf(context.WithValue(ctx, askerKey{}, eff.dataAsker()), c, eff, args)
		return q, args, err
	}
	q, args, err := read(raw)
	if err != nil {
		return DataRequest{}, err
	}
	for _, s := range c.Args {
		if !s.CLIOnly || s.Name == reasonArg.Name || s.Name == selectArg.Name || !args.Given(s.Name) {
			continue
		}
		if without, _, err := read(withoutArg(raw, s.Name)); err == nil && sameRequest(without, q) {
			return DataRequest{}, fmt.Errorf("%s: %w", name, InvalidArg(s.Name, "--%s changes what %s prints, not what it reads, so it cannot be followed: leave it out with --watch", s.Name, name))
		}
	}
	q.Select = SelectPaths(args.String(selectArg.Name))
	return q, nil
}

// sameRequest: a and b read the same, whatever they select.
func sameRequest(a, b DataRequest) bool {
	return a.Resource == b.Resource && a.ArgsJSON == b.ArgsJSON && a.ThreadID == b.ThreadID && a.By == b.By
}

// withoutArg is raw without the argument name, raw itself when it has none.
func withoutArg(raw map[string]string, name string) map[string]string {
	if _, ok := raw[name]; !ok {
		return raw
	}
	out := make(map[string]string, len(raw))
	for k, v := range raw {
		if k != name {
			out[k] = v
		}
	}
	return out
}
