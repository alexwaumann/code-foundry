package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// dataLine is what data watch --json prints of a value or a failure, which has the last value too
// if that still stands.
type dataLine struct {
	Data  json.RawMessage `json:"data,omitempty"`
	Error string          `json:"error,omitempty"`
	Code  string          `json:"code,omitempty"`
}

// readFailure is the code of a read that failed, "" for any other failure.
func readFailure(ce *connect.Error) string {
	for _, d := range ce.Details() {
		if m, err := d.Value(); err == nil {
			if f, ok := m.(*v1.PageCallFailure); ok {
				return f.GetCode()
			}
		}
	}
	return ""
}

// dataFailed reports a read or a watch of a resource that was refused or failed. Its code is on
// stderr as well: pages and scripts name it.
func (cl *cli) dataFailed(name string, code pageapi.ErrorCode, msg string) error {
	fmt.Fprintf(cl.stderr, "code-foundry %s: %s: %s\n", name, code, msg)
	switch {
	case code != pageapi.Invalid:
	case name == "data.read" || name == "data.watch":
		fmt.Fprintln(cl.stderr, "Run `code-foundry data list <resource> --paths` for its arguments and fields.")
	default:
		// The read's own command, whose flags are its arguments.
		fmt.Fprintf(cl.stderr, "Run `code-foundry help %s` for usage.\n", name)
	}
	return &failure{code: code, msg: msg, said: true}
}

// dataReconnect is how long data watch looks for the daemon after losing it.
var dataReconnect = time.Minute

// presentDataWatch prints a resource's value and each later one, a line each (followWatch).
func presentDataWatch(ctx context.Context, cl *cli, c *client.Client, uctx *v1.UiContext, vals map[string]string, asJSON bool) error {
	req := &v1.WatchDataRequest{
		Resource: vals["resource"], ArgsJson: vals["args"], Select: command.SelectPaths(vals["select"]), ThreadId: uctx.GetActiveThreadId(),
	}
	return cl.followWatch(ctx, c, &dataWatch{cl: cl, name: "data.watch", asJSON: asJSON, open: func(ctx context.Context, c *client.Client) (watchStream, error) {
		s, err := c.Data.Watch(ctx, connect.NewRequest(req))
		if err != nil {
			return watchStream{}, err
		}
		return watchStream{s.Receive, func() watchMsg { return s.Msg() }, s.Err, s.Close}, nil
	}})
}

// presentCommandWatch is a command's --watch: the read of its name with its own flags, a line
// each time it changes (followWatch).
func presentCommandWatch(ctx context.Context, cl *cli, c *client.Client, name string, uctx *v1.UiContext, vals map[string]string, asJSON bool) error {
	args := make(map[string]string, len(vals))
	for k, v := range vals {
		if k != "watch" {
			args[k] = v
		}
	}
	req := &v1.WatchCommandRequest{Name: name, Context: uctx, Args: args}
	return cl.followWatch(ctx, c, &dataWatch{cl: cl, name: name, asJSON: asJSON, open: func(ctx context.Context, c *client.Client) (watchStream, error) {
		s, err := c.Command.Watch(ctx, connect.NewRequest(req))
		if err != nil {
			return watchStream{}, err
		}
		return watchStream{s.Receive, func() watchMsg { return s.Msg() }, s.Err, s.Close}, nil
	}})
}

// followWatch prints a value and each later one, a line each, until it is interrupted, its
// stdin closes or nobody reads it any more. The daemon going away does not end it: it watches
// again in the next one, and prints only what is different there. It ends when the watch itself
// is refused.
func (cl *cli) followWatch(ctx context.Context, c *client.Client, w *dataWatch) error {
	name := w.name
	ctx, cancel := cl.untilStdinCloses(ctx)
	defer cancel()
	var lost time.Time // since when no daemon has answered, zero while one does
	for {
		err := w.follow(ctx, c, func() { lost = time.Time{} })
		again := !lost.IsZero()
		if ctx.Err() != nil || errors.Is(err, errNobodyReads) {
			return nil
		}
		// A daemon that runs never ends a watch, so one that does is going. The next one may be
		// there before it can answer.
		if err != nil && !connLost(ctx, err) && (!again || !startingUp(err)) {
			return cl.invokeFailed(name, err)
		}
		if !again {
			lost = time.Now()
			fmt.Fprintf(cl.stderr, "code-foundry %s: the daemon stopped or restarted; watching again\n", name)
		}
		for next := false; !next; {
			select {
			case <-ctx.Done():
				return nil
			case <-time.After(rewaitPause):
			}
			d, cerr := cl.connect(ctx)
			if next = cerr == nil; next {
				c, cl.conn = d, d
			}
			if time.Since(lost) >= dataReconnect {
				return fmt.Errorf("%s: %w", name, errors.Join(errConnLost, err, cerr))
			}
		}
	}
}

// watchMsg is a message of a watch: DataService's or CommandService's.
type watchMsg interface {
	GetDataJson() string
	GetError() string
	GetCode() string
	GetHeartbeat() *v1.StreamHeartbeat
	GetCleared() bool
}

// watchStream is a watch that one daemon answers.
type watchStream struct {
	receive func() bool
	msg     func() watchMsg
	err     func() error
	close   func() error
}

// startingUp: the watch is refused only for now.
func startingUp(err error) bool {
	var ce *connect.Error
	return errors.As(err, &ce) && readFailure(ce) == string(pageapi.Unavailable)
}

// errNobodyReads: stdout is closed, as after `| head`.
var errNobodyReads = errors.New("stdout closed")

// dataWatch is one watch over the daemons that answer it.
type dataWatch struct {
	cl     *cli
	name   string
	open   func(ctx context.Context, c *client.Client) (watchStream, error)
	asJSON bool
	last   string // what was printed last
	value  string // the last value, "" once there is none to have
	shown  string // the last value that was printed without --json
}

// follow prints what one daemon sends until it ends. there is called once the watch is.
func (w *dataWatch) follow(ctx context.Context, c *client.Client, there func()) error {
	stream, err := w.open(ctx, c)
	if err != nil {
		return err
	}
	defer func() { _ = stream.close() }()
	first := true
	for stream.receive() {
		there()
		m := stream.msg()
		if m.GetHeartbeat() != nil {
			continue
		}
		// A daemon that has only just started may have read nothing yet, which says nothing of
		// the value that the one before it gave.
		if m.GetDataJson() != "" || m.GetCleared() {
			w.value = m.GetDataJson()
		}
		v := dataLine{Data: json.RawMessage(w.value), Error: m.GetError(), Code: m.GetCode()}
		// The first value of another daemon may be the last one of the one before.
		if err := w.print(v, first); err != nil {
			return err
		}
		first = false
	}
	return stream.err()
}

func (w *dataWatch) print(v dataLine, first bool) error {
	line := string(v.Data)
	if w.asJSON {
		b, err := json.Marshal(v)
		if err != nil {
			return fmt.Errorf("%s: %w", w.name, err)
		}
		line = string(b)
	}
	failed := v.Error != "" && !w.asJSON
	if failed {
		line = fmt.Sprintf("code-foundry %s: %s: %s", w.name, v.Code, v.Error)
	}
	if first && line == w.last {
		return nil
	}
	w.last = line
	out := w.cl.stdout
	if failed {
		// Who starts during an outage has not had the value yet.
		if len(v.Data) > 0 && string(v.Data) != w.shown {
			if _, err := fmt.Fprintln(out, string(v.Data)); err != nil {
				return errNobodyReads
			}
		}
		out = w.cl.stderr
	}
	w.shown = string(v.Data)
	if _, err := fmt.Fprintln(out, line); err != nil {
		return errNobodyReads
	}
	return nil
}
