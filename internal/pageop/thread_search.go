package pageop

import (
	"context"
	"errors"
	"slices"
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

// threadSearch is the app's search of threads, or with role user what the user sent.
type threadSearch struct{ Deps }

func (threadSearch) Normalize(a *pageapi.ThreadSearchArgs) error {
	a.Query = strings.TrimSpace(a.Query)
	if a.Role == "user" {
		if a.Children != "" || a.Subagents != "" || a.Plugin != "" || a.PerThread != nil {
			return errors.New("role user is the user's own messages: children, subagents, plugin and perThread do not go with it")
		}
		if a.NoProject && len(a.Projects) > 0 {
			return errors.New("noProject is the threads without one: not with projects")
		}
		a.Thread = strings.TrimSpace(a.Thread)
		slices.Sort(a.Projects)
		if a.Full {
			return limited(&a.Limit, command.MaxFullPrompts, command.MaxFullPrompts)
		}
		return limited(&a.Limit, 50, 200)
	}
	if a.Thread != "" || a.NoProject || a.Full {
		return errors.New("thread, noProject and full go with role user, which lists the user's own messages")
	}
	if a.Query == "" {
		return errors.New("query is empty")
	}
	return errors.Join(limited(&a.Limit, 50, thread.MaxSearchLimit), limited(&a.PerThread, thread.DefaultSearchPerThread, thread.MaxSearchLimit))
}

func (p threadSearch) Read(ctx context.Context, a pageapi.ThreadSearchArgs) (out pageapi.ThreadSearchResult, err error) {
	if a.Role == "user" {
		return p.prompts(ctx, a)
	}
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

// prompts are what the user sent: in one thread, in the projects' threads or those without one,
// or in all of them.
func (p threadSearch) prompts(ctx context.Context, a pageapi.ThreadSearchArgs) (out pageapi.ThreadSearchResult, err error) {
	q := command.PromptsRequest(a.Thread, a.Projects, a.NoProject, a.Query, int(*a.Limit))
	res, err := answer(p.Thread.ListPrompts(ctx, connect.NewRequest(q)))
	if err != nil {
		return out, err
	}
	list := publicrecord.Prompts(res.GetPrompts(), int(*a.Limit), a.Full)
	return pageapi.ThreadSearchResult{
		Threads: pageapi.ThreadNameMatches{Items: []pageapi.ThreadNameMatch{}}, Groups: pageapi.ThreadHitGroups{Items: []pageapi.ThreadHits{}}, Prompts: &list,
	}, nil
}
