package pageop

import (
	"context"
	"errors"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/search"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Searches is the user's searches (*search.Store).
type Searches interface {
	List() []search.Entry
	Get(id string) (search.Entry, error)
	Activity() search.Activity
}

var _ Searches = (*search.Store)(nil)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.SearchGet, searchGet{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.SearchRecent, searchRecent{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.SearchActivity, searchActivity{d}) })
}

// searchGet is one search.
type searchGet struct{ Deps }

func (searchGet) Normalize(a *pageapi.SearchArgs) error {
	if a.ID == "" {
		return errors.New("expected a search's id")
	}
	return nil
}

func (p searchGet) Read(_ context.Context, a pageapi.SearchArgs) (pageapi.SearchEntry, error) {
	e, err := p.Searches.Get(a.ID)
	if errors.Is(err, search.ErrNotFound) {
		return pageapi.SearchEntry{}, pageapi.Errorf(pageapi.NotFound, "there is no search with the id %q", a.ID)
	}
	if err != nil {
		return pageapi.SearchEntry{}, err
	}
	return searchEntry(e), nil
}

func (p searchGet) Changes(a pageapi.SearchArgs) []plugin.Change {
	return []plugin.Change{calm(
		plugin.On(p.Bus, func(e search.Changed) bool { return e.ID == a.ID }),
		p.hitChanged(func() []search.Entry {
			e, _ := p.Searches.Get(a.ID)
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

// threadGone is a thread that was removed, which takes its messages out of every search.
func (d Deps) threadGone() plugin.Change {
	return calm(plugin.On(d.Bus, func(e thread.Event) bool { _, ok := e.(thread.Removed); return ok }))
}

// searchRecent is the history.
type searchRecent struct{ Deps }

func (searchRecent) Normalize(*pageapi.None) error { return nil }

func (p searchRecent) Read(context.Context, pageapi.None) (pageapi.SearchHistory, error) {
	list := p.Searches.List()
	out := pageapi.SearchHistory{Entries: make([]pageapi.SearchEntry, len(list))}
	for i, e := range list {
		out.Entries[i] = searchEntry(e)
	}
	return out, nil
}

func (p searchRecent) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{calm(plugin.On[search.Changed](p.Bus, nil), p.hitChanged(p.Searches.List))}
}

// searchEntry is what a page gets of a search.
func searchEntry(e search.Entry) pageapi.SearchEntry {
	out := pageapi.SearchEntry{
		ID: e.ID, Mode: pageapi.SearchMode("SEARCH_MODE_" + strings.ToUpper(string(e.Mode))), Query: e.Query, CreatedAt: utc(e.CreatedAt), FinishedAt: utc(e.FinishedAt),
		Status: searchStatus(e.Status), Error: e.Error, Answer: e.Answer, Hits: make([]pageapi.SearchHit, len(e.Hits)), Steps: make([]pageapi.SearchStep, len(e.Steps)),
		Searches: e.Searches(), ThreadsRead: e.ThreadsRead(), ClaudeSessionID: e.ClaudeSessionID, Model: e.Model, CostUSD: e.CostUSD,
		DurationMs: int(e.Duration.Milliseconds()), Unseen: e.Unseen, PromotedThreadID: e.PromotedThreadID, FindHits: e.FindHits,
	}
	for i, h := range e.Hits {
		out.Hits[i] = pageapi.SearchHit{
			N: h.N, ThreadID: h.ThreadID, ThreadName: h.ThreadName, Archived: h.Archived, ItemID: h.ItemID, Ordinal: int(h.Ordinal),
			ItemCreatedAt: utc(h.ItemCreatedAt), Quote: h.Quote, Why: h.Why, Opened: h.Opened, ReportedAt: utc(h.ReportedAt),
		}
		if h.Speaker != "" {
			out.Hits[i].Speaker = pageapi.SearchSpeaker("SEARCH_SPEAKER_" + strings.ToUpper(string(h.Speaker)))
		}
	}
	for i, s := range e.Steps {
		out.Steps[i] = pageapi.SearchStep{
			Index: s.Index, Kind: pageapi.SearchStepKind("AGENT_SEARCH_STEP_KIND_" + strings.ToUpper(string(s.Kind))), Done: s.Done, Failed: s.Failed, Text: s.Text,
			Query: s.Query, Hits: s.Hits, ThreadID: s.ThreadID, ThreadName: s.ThreadName, FromOrdinal: int(s.From), ToOrdinal: int(s.To),
		}
	}
	return out
}

func searchStatus(s search.Status) pageapi.SearchStatus {
	if s == "" {
		return ""
	}
	return pageapi.SearchStatus("SEARCH_STATUS_" + strings.ToUpper(string(s)))
}

// searchActivity is what the sidebar shows of the searches.
type searchActivity struct{ Deps }

func (searchActivity) Normalize(*pageapi.None) error { return nil }

func (p searchActivity) Read(context.Context, pageapi.None) (pageapi.SearchActivityState, error) {
	a := p.Searches.Activity()
	return pageapi.SearchActivityState{Running: a.Running, RunningID: a.RunningID, UnseenID: a.UnseenID, UnseenStatus: searchStatus(a.UnseenStatus), UnseenHits: a.UnseenHits}, nil
}

func (p searchActivity) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{plugin.On[search.Activity](p.Bus, nil), p.threadGone()}
}
