package plugin_test

import (
	"context"
	"fmt"
	"sync/atomic"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// sessions names the pages that oneWatch opens.
var sessions atomic.Int64

// pageWatch is a page of a plugin that follows what q asks for, and nothing else. A watch that
// is refused gives the reason and no channel.
func (e *env) pageWatch(ctx context.Context, q plugin.FrontendCall) (<-chan plugin.ResourceSnapshot, error) {
	return e.oneWatch(ctx, plugin.PageWatch{Resource: q.Command, ArgsJSON: q.ArgsJSON, Select: q.Select},
		func(ctx context.Context, session string) (*plugin.PageWatches, error) {
			return e.m.WatchFrontendResources(ctx, q, session)
		})
}

// fileWatch is the same for a trusted file.
func (e *env) fileWatch(ctx context.Context, name, args string, fields ...string) (<-chan plugin.ResourceSnapshot, error) {
	return e.oneWatch(ctx, plugin.PageWatch{Resource: name, ArgsJSON: args, Select: fields}, e.m.WatchArtifactResources)
}

func (e *env) oneWatch(ctx context.Context, watch plugin.PageWatch, open func(context.Context, string) (*plugin.PageWatches, error)) (<-chan plugin.ResourceSnapshot, error) {
	ctx, cancel := context.WithCancel(ctx)
	session := fmt.Sprint("one-", sessions.Add(1))
	w, err := open(ctx, session)
	if err != nil {
		cancel()
		return nil, err
	}
	watch.ID = 1
	if err := e.m.ChangePageWatches(session, []plugin.PageWatch{watch}, nil); err != nil {
		cancel()
		return nil, err
	}
	// The latest value alone, as a page that does not take its values finds it.
	out := make(chan plugin.ResourceSnapshot, 1)
	take := func() error {
		values, _ := w.Take()
		for _, v := range values {
			if v.Refused {
				return v.Err
			}
			select {
			case <-out:
			default:
			}
			out <- v.ResourceSnapshot
		}
		return nil
	}
	if err := take(); err != nil {
		cancel()
		return nil, err
	}
	go func() {
		defer cancel()
		defer close(out)
		for {
			select {
			case <-w.Changed():
				_ = take()
			case <-w.Over():
				return
			}
		}
	}()
	return out, nil
}
