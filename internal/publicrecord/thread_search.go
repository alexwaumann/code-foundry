package publicrecord

import (
	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ThreadSearch is a search of threads as thread.search gives it: the read and the command
// make theirs of one answer of the search here, so that the command's text and its --json
// are of the same search.
func ThreadSearch(res *v1.SearchThreadsResponse) pageapi.ThreadSearchResult {
	out := pageapi.ThreadSearchResult{
		Threads: pageapi.ThreadNameMatches{Items: []pageapi.ThreadNameMatch{}, Total: res.GetTotalNames()},
		Groups:  pageapi.ThreadHitGroups{Items: []pageapi.ThreadHits{}, Total: res.GetTotalThreads(), HitCount: res.GetTotalHits()},
		Partial: res.GetTruncated(), CaseSensitive: res.GetCaseSensitive(), NamesOnly: res.GetNamesOnly(),
	}
	for _, t := range res.GetThreads() {
		out.Threads.Items = append(out.Threads.Items, pageapi.ThreadNameMatch{
			ThreadID: t.GetThreadId(), Name: t.GetName(), Ranges: matchRanges(t.GetRanges()), Archived: t.GetArchived(), LastActivityAt: Time(t.GetLastActivityAt()),
		})
	}
	out.Threads.More = int(out.Threads.Total) > len(out.Threads.Items)
	for _, g := range res.GetGroups() {
		group := pageapi.ThreadHits{ThreadID: g.GetThreadId(), ThreadName: g.GetThreadName(), Archived: g.GetArchived(), Items: []pageapi.ThreadHit{}, Total: g.GetTotalHits()}
		for _, h := range g.GetHits() {
			group.Items = append(group.Items, pageapi.ThreadHit{
				ItemID: h.GetItemId(), Ordinal: int(h.GetOrdinal()), Speaker: Named[pageapi.SearchSpeaker](h.GetSpeaker()), CreatedAt: Time(h.GetCreatedAt()),
				Snippet: h.GetSnippet(), Ranges: matchRanges(h.GetRanges()), ParentToolUseID: h.GetParentToolUseId(),
			})
		}
		group.More = int(group.Total) > len(group.Items)
		out.Groups.Items = append(out.Groups.Items, group)
	}
	out.Groups.More = int(out.Groups.Total) > len(out.Groups.Items)
	return out
}

func matchRanges(list []*v1.SearchMatchRange) []pageapi.TextRange {
	out := []pageapi.TextRange{}
	for _, r := range list {
		out = append(out, pageapi.TextRange{Start: int(r.GetStart()), End: int(r.GetEnd())})
	}
	return out
}
