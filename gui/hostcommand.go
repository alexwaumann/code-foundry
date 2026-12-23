package main

import (
	"context"
	"encoding/json"
	"log/slog"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/client"
)

const (
	// hostCommandWait bounds one command of the host's.
	hostCommandWait = 10 * time.Second
	// hostWindowRetry is how often a command that needs a window's page is tried again until the
	// page is there, for hostCommandWait at most.
	hostWindowRetry = 200 * time.Millisecond
)

// invokeAsWindow runs a command as the app's window does, and returns its result's JSON. The view
// makes it the window's: a call that names none is an unnamed caller's, and the commands that are the
// window's alone want its token too (docs/notes/internal-commands.md).
func invokeAsWindow(ctx context.Context, c codefoundryv1connect.CommandServiceClient, name string, args map[string]string) (string, error) {
	res, err := c.Invoke(ctx, connect.NewRequest(&v1.InvokeCommandRequest{
		Name: name, Args: args, Context: &v1.UiContext{ActiveView: "dictation"},
	}))
	if err != nil {
		return "", err
	}
	return res.Msg.GetResultJson(), nil
}

// hostCommands runs commands for what is native, such as the menu bar item's menu: a user action
// there is the same command as in the window.
type hostCommands struct {
	invoke func(ctx context.Context, name string, args map[string]string) (resultJSON string, err error)
	log    *slog.Logger
	wait   time.Duration
	retry  time.Duration
}

// newHostCommands runs them with the window's token, read at each: a restarted daemon has another.
func newHostCommands(endpoint func() (client.Endpoint, error), log *slog.Logger) *hostCommands {
	return &hostCommands{
		invoke: func(ctx context.Context, name string, args map[string]string) (string, error) {
			ep, err := endpoint()
			if err != nil {
				return "", err
			}
			return invokeAsWindow(ctx, client.NewLoopback(ep.BaseURL, ep.Token).Command, name, args)
		},
		log: log, wait: hostCommandWait, retry: hostWindowRetry,
	}
}

// run runs a command. A failure is only logged, without the args.
func (h *hostCommands) run(name string, args map[string]string) {
	ctx, cancel := context.WithTimeout(context.Background(), h.wait)
	defer cancel()
	if _, err := h.invoke(ctx, name, args); err != nil {
		h.log.Warn("a command of the menu bar", "name", name, "err", err)
	}
}

// show runs a command that shows something in the window, once its page is there to be told: it may
// still load, or be on its way back to a daemon that restarted.
func (h *hostCommands) show(name string, args map[string]string) {
	ctx, cancel := context.WithTimeout(context.Background(), h.wait)
	defer cancel()
	for {
		result, err := h.invoke(ctx, name, args)
		if err == nil && !noWindow(result) {
			return
		}
		select {
		case <-ctx.Done():
			h.log.Warn("a command of the menu bar: no window took it", "name", name, "err", err)
			return
		case <-time.After(h.retry):
		}
	}
}

// noWindow reports whether a result says that no window was there (command.EmitResult).
func noWindow(resultJSON string) bool {
	var r struct {
		Windows *int `json:"windows"`
	}
	return json.Unmarshal([]byte(resultJSON), &r) == nil && r.Windows != nil && *r.Windows == 0
}
