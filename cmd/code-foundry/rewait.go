package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// errConnLost: the daemon went away during a call the CLI was still waiting on (it
// stopped or restarted: `daemon stop`, an update's `app restart`, quitting the app).
// Exit 1, like any failure, with words that say what happened.
var errConnLost = errors.New("daemon connection lost (it stopped or restarted)")

// connLost reports whether err is the daemon going away rather than the CLI giving up:
// the call was cancelled (the daemon's handler context on shutdown) or the connection
// broke, while the CLI's own ctx is still live. An Unavailable that the daemon sent is its
// answer (GitHub cannot be reached), not its end. A stream that a killed daemon left in
// the middle has the code of a protocol error.
func connLost(ctx context.Context, err error) bool {
	if ctx.Err() != nil {
		return false
	}
	switch connect.CodeOf(err) {
	case connect.CodeCanceled:
		return true
	case connect.CodeUnavailable:
		return !connect.IsWireError(err)
	}
	return errors.Is(err, io.ErrUnexpectedEOF)
}

// rewaitDefaultFor is thread.wait's and thread.send's default for, when the command's
// spec does not say.
const rewaitDefaultFor = 10 * time.Minute

// rewait retries a wait the daemon dropped by going away, once, for the time left of
// its --for: thread.wait as it was, and the wait half of thread.send --wait as a
// thread.wait (the message was sent; sending again would repeat it), whose --json is thread.send's
// without the item. Connect brings the
// daemon back (starting it when none runs). Anything else, or no time left, keeps err.
func (cl *cli) rewait(ctx context.Context, cmd *v1.Command, uctx *v1.UiContext, vals map[string]string, start time.Time, err error) (*v1.InvokeCommandResponse, error) {
	name := cmd.GetName()
	wait := map[string]string{}
	switch name {
	case "thread.wait":
		for k, v := range vals {
			wait[k] = v
		}
	case "thread.send":
		if b, _ := strconv.ParseBool(vals["wait"]); !b {
			return nil, err
		}
		if id := vals["id"]; id != "" {
			wait["id"] = id
		}
	default:
		return nil, err
	}
	limit := rewaitDefaultFor
	for _, a := range cmd.GetArgs() {
		if a.GetName() == "for" && a.GetDefaultValue() != "" {
			if d, perr := time.ParseDuration(a.GetDefaultValue()); perr == nil {
				limit = d
			}
		}
	}
	if v := strings.TrimSpace(vals["for"]); v != "" {
		d, perr := time.ParseDuration(v)
		if perr != nil {
			return nil, err
		}
		limit = d
	}
	if time.Since(start) >= limit-time.Second {
		return nil, err
	}
	fmt.Fprintf(cl.stderr, "code-foundry %s: the daemon stopped or restarted while waiting; waiting again\n", name)
	// A daemon that is stopping still holds its lock for a moment, and a daemon started
	// meanwhile gives up: connect again until one answers, within the time left.
	for try := 1; ; try++ {
		select {
		case <-ctx.Done():
			return nil, err
		case <-time.After(rewaitPause):
		}
		if c, cerr := cl.connect(ctx); cerr == nil {
			cl.conn = c
			break
		} else if try >= rewaitConnectTries || time.Since(start) >= limit-time.Second {
			return nil, fmt.Errorf("%w; reconnecting: %w", err, cerr)
		}
	}
	left := (limit - time.Since(start)).Truncate(time.Second)
	if left < time.Second {
		return nil, err
	}
	wait["for"] = left.String()
	return cl.invoke(ctx, &v1.Command{Name: "thread.wait"}, uctx, wait, false, opens{})
}

// rewaitPause is how long rewait lets a stopping daemon go before connecting again;
// rewaitConnectTries how many connects it makes.
var (
	rewaitPause        = time.Second
	rewaitConnectTries = 3
)
