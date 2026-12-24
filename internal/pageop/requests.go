package pageop

import (
	"context"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.RequestList, requestList{d}) })
}

// Requests is the queue of what the user has to allow (internal/store/request).
type Requests interface {
	List(thread string) []request.Request
	// ReadsFreely reports whether thread may have a terminal's text without asking the user
	// (request/reads.go).
	ReadsFreely(thread string, t terminal.Terminal) bool
}

// requestList is the queue.
type requestList struct{ Deps }

func (requestList) Normalize(a *pageapi.RequestListArgs) error {
	a.Thread = strings.TrimSpace(a.Thread)
	return nil
}

func (r requestList) Read(_ context.Context, a pageapi.RequestListArgs) (out pageapi.RequestListResult, err error) {
	if a.Thread != "" {
		if _, err := r.Threads.thread(a.Thread); err != nil {
			return out, err
		}
	}
	for _, q := range r.Requests.List(a.Thread) {
		out.Items = append(out.Items, publicrecord.UserRequest(q))
	}
	return out, nil
}

func (r requestList) Changes(a pageapi.RequestListArgs) []plugin.Change {
	return []plugin.Change{plugin.On(r.Bus, func(e request.Changed) bool { return a.Thread == "" || e.Thread == a.Thread })}
}
