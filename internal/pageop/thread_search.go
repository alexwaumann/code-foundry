package pageop

import (
	"context"
	"errors"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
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
	q := &v1.SearchThreadsRequest{Query: a.Query, ProjectIds: a.Projects, Limit: *a.Limit, PerThread: *a.PerThread}
	for include, wanted := range map[v1.SearchInclude]bool{
		v1.SearchInclude_SEARCH_INCLUDE_CHILDREN: a.Children, v1.SearchInclude_SEARCH_INCLUDE_SUBAGENTS: a.Subagents, v1.SearchInclude_SEARCH_INCLUDE_OWNED: a.Owned,
	} {
		if wanted {
			q.Include = append(q.Include, include)
		}
	}
	res, err := answer(p.Thread.Search(ctx, connect.NewRequest(q)))
	if err != nil {
		return out, err
	}
	out = pageapi.ThreadSearchResult{
		Threads: pageapi.ThreadNameMatches{Items: []pageapi.ThreadNameMatch{}, Total: res.GetTotalNames()},
		Groups:  pageapi.ThreadHitGroups{Items: []pageapi.ThreadHits{}, Total: res.GetTotalThreads(), HitCount: res.GetTotalHits()},
		Partial: res.GetTruncated(), CaseSensitive: res.GetCaseSensitive(), NamesOnly: res.GetNamesOnly(),
	}
	for _, t := range res.GetThreads() {
		out.Threads.Items = append(out.Threads.Items, pageapi.ThreadNameMatch{
			ThreadID: t.GetThreadId(), Name: t.GetName(), Ranges: matchRanges(t.GetRanges()), Archived: t.GetArchived(), LastActivityAt: timeOf(t.GetLastActivityAt()),
		})
	}
	out.Threads.More = int(out.Threads.Total) > len(out.Threads.Items)
	for _, g := range res.GetGroups() {
		group := pageapi.ThreadHits{ThreadID: g.GetThreadId(), ThreadName: g.GetThreadName(), Archived: g.GetArchived(), Items: []pageapi.ThreadHit{}, Total: g.GetTotalHits()}
		for _, h := range g.GetHits() {
			group.Items = append(group.Items, pageapi.ThreadHit{
				ItemID: h.GetItemId(), Ordinal: int(h.GetOrdinal()), Speaker: named[pageapi.SearchSpeaker](h.GetSpeaker()), CreatedAt: timeOf(h.GetCreatedAt()),
				Snippet: h.GetSnippet(), Ranges: matchRanges(h.GetRanges()), ParentToolUseID: h.GetParentToolUseId(),
			})
		}
		group.More = int(group.Total) > len(group.Items)
		out.Groups.Items = append(out.Groups.Items, group)
	}
	out.Groups.More = int(out.Groups.Total) > len(out.Groups.Items)
	return out, nil
}

func matchRanges(list []*v1.SearchMatchRange) []pageapi.TextRange {
	out := []pageapi.TextRange{}
	for _, r := range list {
		out = append(out, pageapi.TextRange{Start: int(r.GetStart()), End: int(r.GetEnd())})
	}
	return out
}
