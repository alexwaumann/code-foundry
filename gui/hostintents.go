package main

import (
	"context"
	"log/slog"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/client"
)

// The ShowView names the host acts on: command.ViewDictationAllow, DictationPasteLast,
// DictationRecentOpen, DictationHoldPause and DictationHoldResume (the host does not link the
// command package, which brings every store with it).
const (
	viewDictationAllow     = "dictation.allow"
	viewDictationPasteLast = "dictation.paste-last"
	viewDictationRecent    = "dictation.recent.open"
	viewDictationPause     = "dictation.hold-key.pause"
	viewDictationResume    = "dictation.hold-key.resume"
)

// hostIntents is what the host does, by ShowView name. A command that only the host can carry
// out emits a ShowView of its own and has an entry here (main.go). Each runs on the watcher's
// goroutine, so it returns at once.
type hostIntents map[string]func()

// intentRetry is how long the watcher waits before reconnecting to the daemon.
const intentRetry = 2 * time.Second

// intentStream is the client side of UiService.WatchIntents.
type intentStream interface {
	Receive() bool
	Msg() *v1.UiIntent
	Err() error
	Close() error
}

// hostIntentWatcher follows UiService.WatchIntents for the intents only the host can act
// on: AXIsProcessTrustedWithOptions has to run in the process that needs the grant, and the
// page talks only to the daemon. It runs with the window hidden too. Windows get their
// intents on the shared events stream, so this one does not count as a window.
type hostIntentWatcher struct {
	// open starts a stream; ending ctx must end it.
	open  func(ctx context.Context) (intentStream, error)
	log   *slog.Logger
	retry time.Duration
	do    hostIntents
}

// watchHostIntents runs the watcher until ctx ends, reconnecting when the daemon restarts.
func watchHostIntents(ctx context.Context, connectDaemon func(context.Context) (*client.Client, error), do hostIntents, log *slog.Logger) {
	w := hostIntentWatcher{
		open: func(ctx context.Context) (intentStream, error) {
			c, err := connectDaemon(ctx)
			if err != nil {
				return nil, err
			}
			return c.UI.WatchIntents(ctx, connect.NewRequest(&v1.WatchIntentsRequest{}))
		},
		log:   log,
		retry: intentRetry,
		do:    do,
	}
	w.run(ctx)
}

func (w *hostIntentWatcher) run(ctx context.Context) {
	for ctx.Err() == nil {
		err := w.once(ctx)
		if ctx.Err() != nil {
			return
		}
		w.log.Debug("intent watch ended; reconnecting", "err", err)
		select {
		case <-ctx.Done():
			return
		case <-time.After(w.retry):
		}
	}
}

func (w *hostIntentWatcher) once(ctx context.Context) error {
	stream, err := w.open(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = stream.Close() }()
	for stream.Receive() {
		name := stream.Msg().GetShowView().GetName()
		if do := w.do[name]; do != nil {
			w.log.Info("a command for the host", "name", name)
			do()
		}
	}
	return stream.Err()
}
