package pageop

import (
	"context"
	"errors"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/search"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Searches is the user's searches (*search.Store).
type Searches interface {
	List() []search.Entry
	Get(id string) (search.Entry, error)
}

var _ Searches = (*search.Store)(nil)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.SearchList, searchList{d}) })
}

// searchList is the history, or one search of it.
type searchList struct{ Deps }

// searchesMost is how many searches the history keeps (search.Store), and a page of it has.
const searchesMost = 50

func (searchList) Normalize(a *pageapi.SearchListArgs) error {
	if a.Search != "" && (a.After != "" || a.Limit != 0) {
		return errors.New("search: one search is no page; leave out after and limit")
	}
	return checkLimit(&a.Limit, searchesMost, searchesMost)
}

func (p searchList) Read(_ context.Context, a pageapi.SearchListArgs) (pageapi.SearchHistory, error) {
	if a.Search != "" {
		e, err := p.Searches.Get(a.Search)
		if errors.Is(err, search.ErrNotFound) {
			return pageapi.SearchHistory{}, pageapi.Errorf(pageapi.NotFound, "there is no search with the id %q", a.Search)
		}
		if err != nil {
			return pageapi.SearchHistory{}, err
		}
		return pageapi.SearchHistory{Items: []pageapi.SearchEntry{searchEntry(e)}}, nil
	}
	list := p.Searches.List()
	if a.After != "" {
		i := slices.IndexFunc(list, func(e search.Entry) bool { return e.ID == a.After })
		if i < 0 {
			return pageapi.SearchHistory{}, pageapi.Errorf(pageapi.Changed, "the search %q that the page ended with is gone: start again", a.After)
		}
		list = list[i+1:]
	}
	out := pageapi.SearchHistory{}
	if len(list) > a.Limit {
		list = list[:a.Limit]
		out.More, out.Next = true, list[len(list)-1].ID
	}
	out.Items = make([]pageapi.SearchEntry, len(list))
	for i, e := range list {
		out.Items[i] = searchEntry(e)
	}
	return out, nil
}

func (p searchList) Changes(a pageapi.SearchListArgs) []plugin.Change {
	if a.Search == "" {
		return []plugin.Change{calm(plugin.On[search.Changed](p.Bus, nil), p.hitChanged(p.Searches.List))}
	}
	return []plugin.Change{calm(
		plugin.On(p.Bus, func(e search.Changed) bool { return e.ID == a.Search }),
		p.hitChanged(func() []search.Entry {
			e, _ := p.Searches.Get(a.Search)
			return []search.Entry{e}
		}),
	)}
}

// hitChanged is a change when a hit of entries says another thing of its thread: its name, or
// whether it is archived. A thread that is removed takes its hits with it, and entries no
// longer says that it had any.
func (d Deps) hitChanged(entries func() []search.Entry) plugin.Change {
	type shown struct {
		name     string
		archived bool
	}
	return onThreadFact(d, "", func(t thread.Thread) shown { return shown{t.Name, !t.ArchivedAt.IsZero()} }, func(id string) bool {
		if _, there := d.Threads.Snapshot().Thread(id); !there {
			return true
		}
		return slices.ContainsFunc(entries(), func(e search.Entry) bool {
			return slices.ContainsFunc(e.Hits, func(h search.Hit) bool { return h.ThreadID == id })
		})
	})
}

// searchEntry is what a page gets of a search.
func searchEntry(e search.Entry) pageapi.SearchEntry {
	out := pageapi.SearchEntry{
		ID: e.ID, Mode: closed[pageapi.SearchMode](string(e.Mode)), Query: e.Query, CreatedAt: utc(e.CreatedAt), EndedAt: utc(e.FinishedAt),
		State: searchState(e.Status), Error: e.Error, Answer: e.Answer, Hits: make([]pageapi.SearchHit, len(e.Hits)), Steps: make([]pageapi.SearchStep, len(e.Steps)),
		Searches: e.Searches(), ThreadsRead: e.ThreadsRead(), ClaudeSessionID: e.ClaudeSessionID, Model: e.Model, CostUSD: e.CostUSD,
		DurationMs: int(e.Duration.Milliseconds()), Unseen: e.Unseen, PromotedThreadID: e.PromotedThreadID, FindHits: e.FindHits,
	}
	for i, h := range e.Hits {
		out.Hits[i] = pageapi.SearchHit{
			N: h.N, ThreadID: h.ThreadID, ThreadName: h.ThreadName, Archived: h.Archived, ItemID: h.ItemID, Ordinal: int(h.Ordinal),
			CreatedAt: utc(h.ItemCreatedAt), Quote: h.Quote, Why: h.Why, Opened: h.Opened, ReportedAt: utc(h.ReportedAt),
			Speaker: closed[pageapi.SearchSpeaker](string(h.Speaker)),
		}
	}
	for i, s := range e.Steps {
		out.Steps[i] = pageapi.SearchStep{
			Index: s.Index, Kind: closed[pageapi.SearchStepKind](string(s.Kind)), Done: s.Done, Failed: s.Failed, Text: s.Text,
			Query: s.Query, Hits: s.Hits, ThreadID: s.ThreadID, ThreadName: s.ThreadName, FromOrdinal: int(s.From), ToOrdinal: int(s.To),
		}
	}
	return out
}

// searchState has the contract's word for a search that somebody stopped.
func searchState(s search.Status) pageapi.SearchState {
	if s == search.StatusStopped {
		return "cancelled"
	}
	return closed[pageapi.SearchState](string(s))
}
