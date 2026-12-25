package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/client"
)

// stopWait is how long a restart waits for the old daemon to stop answering, longer than
// the daemon's own shutdown takes; stopPoll how often it asks.
var (
	stopWait = 10 * time.Second
	stopPoll = 50 * time.Millisecond
)

// waitForStop returns once the daemon that answered a restart or a stop no longer does (it
// stops a moment after its answer), or another one has its place: the next command would get
// the old one. app.restart --window stops no daemon, and neither does a thread's call that waits
// for the user's yes.
func waitForStop(ctx context.Context, cl *cli, c *client.Client, _ *v1.UiContext, vals map[string]string, res *v1.InvokeCommandResponse, _ io.Writer) error {
	if vals["window"] == "true" || waitsForYes(res) {
		return nil
	}
	ctx, cancel := context.WithTimeoutCause(ctx, stopWait, errStillThere)
	defer cancel()
	var old int32
	for {
		ping, err := pingOnce(ctx, c)
		switch {
		case err == nil && old == 0:
			old = ping.GetPid()
		case err == nil && ping.GetPid() != old:
			return nil
		case err != nil && ctx.Err() == nil && connect.CodeOf(err) != connect.CodeDeadlineExceeded:
			return nil
		}
		select {
		case <-ctx.Done():
			if errors.Is(context.Cause(ctx), errStillThere) {
				fmt.Fprintf(cl.stderr, "warning: the old daemon has not stopped after %s\n", stopWait)
			}
			return nil
		case <-time.After(stopPoll):
		}
	}
}

var errStillThere = errors.New("the old daemon has not stopped")

// waitsForYes reports a call that waits for the user's yes (command.AskedResult names its
// request): nothing stops until they give it.
func waitsForYes(res *v1.InvokeCommandResponse) bool {
	var asked struct {
		RequestID string `json:"requestId"`
	}
	return json.Unmarshal([]byte(res.GetResultJson()), &asked) == nil && asked.RequestID != ""
}

// pingOnce asks with a limit of its own: a daemon that is stopping may take the call and
// never answer it.
func pingOnce(ctx context.Context, c *client.Client) (*v1.PingResponse, error) {
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	return c.Ping(ctx)
}
