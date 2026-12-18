package command

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// A command with the name of a page operation's read takes its arguments and prints, with
// --json, what that read gives (docs/ARCHITECTURE.md §15): the command asks the read itself,
// through the data that data.read reads, so the two cannot differ. Its text is its own.

// SetData is where the commands read what pages read: data.read, and the --json of every
// command with the name of a read. Without it (a test that registers only a domain) such a
// command prints its text and no JSON.
func (r *Registry) SetData(b DataBackend) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.data = b
}

// sameRead is the read called name with the command's own arguments, those that are not
// CLIOnly, as R; ok is false without data to read. more are arguments of the read that the
// command gives in its own way (a CLIOnly flag that stands for some of them); a nil one is left
// out, also when the command's flag has it.
func sameRead[R any](ctx context.Context, r *Registry, uctx Context, name string, a Args, more map[string]any) (R, bool, error) {
	r.mu.RLock()
	c := r.cmds[name]
	r.mu.RUnlock()
	args := map[string]any{}
	if c != nil {
		args = readArgs(c.Args, a)
	}
	for k, v := range more {
		if v == nil {
			delete(args, k) // an argument that the read must not be given
			continue
		}
		args[k] = v
	}
	return readAs[R](ctx, r, uctx, name, args)
}

// readOnce is sameRead for a command that prints the read both as its text and as --json: the
// two are made of one answer, so that they cannot differ. Without the app's data it fails, as
// the command has nothing else to print.
func readOnce[R any](ctx context.Context, r *Registry, uctx Context, name string, a Args, more map[string]any) (R, error) {
	v, ok, err := sameRead[R](ctx, r, uctx, name, a, more)
	if err == nil && !ok {
		err = Failed(errors.New("the app's data cannot be read here"))
	}
	return v, err
}

// readAs is what the read called name gives with args, as R: a command that prints a record
// that a read has (the message that thread.send sent, as thread.item gives it). ok is false
// without data to read.
func readAs[R any](ctx context.Context, r *Registry, uctx Context, name string, args map[string]any) (out R, ok bool, err error) {
	r.mu.RLock()
	b := r.data
	r.mu.RUnlock()
	if b == nil {
		return out, false, nil
	}
	if args == nil {
		// A read's arguments are an object, also when none is given.
		args = map[string]any{}
	}
	js, err := json.Marshal(args)
	if err != nil {
		return out, false, fmt.Errorf("%s: %w", name, err)
	}
	// The thread a read names is the one whose agent asks; the user in a window that shows a
	// thread is no thread's agent, and reads what the user may (Context.FromUser).
	thread := uctx.CallerThreadID
	if uctx.FromUser() {
		thread = ""
	}
	raw, err := b.ReadData(ctx, DataRequest{Resource: name, ArgsJSON: string(js), ThreadID: thread})
	if err != nil {
		return out, false, err
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return out, false, fmt.Errorf("%s: %w", name, err)
	}
	return out, true, nil
}

// withRecord is res with the record that readAs gives as its JSON, or as it is without data.
func withRecord[R any](ctx context.Context, r *Registry, uctx Context, res Result, name string, args map[string]any) (Result, error) {
	v, ok, err := readAs[R](ctx, r, uctx, name, args)
	if err != nil || !ok {
		return res, err
	}
	res.JSON = v
	return res, nil
}

// withRead is res with the read called name as its JSON (sameRead, with more), or as it is
// without data.
func withRead[R any](ctx context.Context, r *Registry, uctx Context, name string, a Args, res Result, more map[string]any) (Result, error) {
	v, ok, err := sameRead[R](ctx, r, uctx, name, a, more)
	if err != nil || !ok {
		return res, err
	}
	res.JSON = v
	return res, nil
}

// readArgs are a's values as the read's arguments: a flag's name without its hyphens, in the
// read's case (--per-thread is perThread), with the value of its type. A bool that the caller
// did not give is left out, so that a read's yes/no/either (--pinned) stays either.
func readArgs(specs []ArgSpec, a Args) map[string]any {
	out := map[string]any{}
	for _, s := range specs {
		if s.CLIOnly || !a.Has(s.Name) {
			continue
		}
		name := argName(s.Name)
		switch {
		case s.Type == Bool:
			if a.Given(s.Name) || a.Bool(s.Name) {
				out[name] = a.Bool(s.Name)
			}
		case s.Type == Int:
			out[name] = a.Int(s.Name)
		case s.Repeatable || s.IDList:
			// An empty one is left out: a read takes no null for a list.
			if list := splitList(strings.ReplaceAll(a.String(s.Name), "\n", ",")); len(list) > 0 {
				out[name] = list
			}
		default:
			out[name] = a.String(s.Name)
		}
	}
	return out
}

// argName is a flag's name as an argument's: per-thread is perThread.
func argName(flag string) string {
	words := strings.Split(flag, "-")
	for i := 1; i < len(words); i++ {
		if words[i] != "" {
			words[i] = strings.ToUpper(words[i][:1]) + words[i][1:]
		}
	}
	return strings.Join(words, "")
}
