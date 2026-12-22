package pageop

import (
	"context"
	"errors"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.ThreadSearch, threadSearch{d}) })
}

// threadSearch is the app's search of threads.
type threadSearch struct{ Deps }

func (threadSearch) Normalize(a *pageapi.ThreadSearchArgs) error {
	if a.Query = strings.TrimSpace(a.Query); a.Query == "" {
		return errors.New("query is empty")
	}
	return errors.Join(limited(&a.Limit, 50, thread.MaxSearchLimit), limited(&a.PerThread, thread.DefaultSearchPerThread, thread.MaxSearchLimit))
}

func (p threadSearch) Read(ctx context.Context, a pageapi.ThreadSearchArgs) (out pageapi.ThreadSearchResult, err error) {
	q := &v1.SearchThreadsRequest{Query: a.Query, ProjectIds: a.Projects, Owner: command.PluginOwner(a.Plugin), Limit: *a.Limit, PerThread: *a.PerThread}
	for name, asked := range map[v1.SearchInclude]pageapi.Inclusion{
		v1.SearchInclude_SEARCH_INCLUDE_CHILDREN: a.Children, v1.SearchInclude_SEARCH_INCLUDE_SUBAGENTS: a.Subagents,
	} {
		switch asked {
		case "include":
			q.Include = append(q.Include, name)
		case "only":
			q.Only = append(q.Only, name)
		}
	}
	res, err := answer(p.Thread.Search(ctx, connect.NewRequest(q)))
	if err != nil {
		return out, err
	}
	return publicrecord.ThreadSearch(res), nil
}
