package pageop

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.WatchedJSON(pageapi.ThreadGet, threadGet{d}) })
}

// threadGet is one thread. Like a command, it also takes the end of an id.
type threadGet struct{ Deps }

func (threadGet) Normalize(a *pageapi.ThreadGetArgs) error { return needID((*string)(&a.ID)) }

func (p threadGet) Read(ctx context.Context, a pageapi.ThreadGetArgs) (json.RawMessage, error) {
	t, ok := p.Threads.Snapshot().Thread(string(a.ID))
	if !ok {
		id, err := command.ResolveThread(ctx, p.Thread, "id", string(a.ID))
		if err != nil {
			code := failure(err)
			if errors.Is(err, command.ErrInvalidArgs) {
				code = pageapi.Invalid // the end of several
			}
			return nil, &pageapi.Error{Code: code, Err: err}
		}
		if t, err = p.Threads.thread(id); err != nil {
			return nil, err
		}
	}
	return p.Threads.row(t)
}

func (p threadGet) Changes(a pageapi.ThreadGetArgs) []plugin.Change {
	return []plugin.Change{calm(plugin.On(p.Bus, func(e thread.Event) bool { return strings.HasSuffix(threadOf(e), string(a.ID)) }))}
}
