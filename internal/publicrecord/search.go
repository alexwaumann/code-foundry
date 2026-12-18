package publicrecord

import (
	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// SearchEntry is a search as search.get gives it, of the search service's answer: what a
// command that changed a search prints, in the words that search.get's own text has.
func SearchEntry(e *v1.SearchEntry) pageapi.SearchEntry {
	out := pageapi.SearchEntry{
		ID: e.GetId(), Mode: Named[pageapi.SearchMode](e.GetMode()), Query: e.GetQuery(), CreatedAt: Time(e.GetCreatedAt()),
		EndedAt: Time(e.GetFinishedAt()), Status: searchStatus(e.GetStatus()), Error: e.GetError(), Answer: e.GetAnswer(),
		Hits: make([]pageapi.SearchHit, len(e.GetHits())), Steps: make([]pageapi.SearchStep, len(e.GetSteps())),
		Searches: int(e.GetSearches()), ThreadsRead: int(e.GetThreadsRead()), ClaudeSessionID: e.GetClaudeSessionId(), Model: e.GetModel(),
		CostUSD: e.GetCostUsd(), DurationMs: int(e.GetDurationMs()), Unseen: e.GetUnseen(), PromotedThreadID: e.GetPromotedThreadId(),
		FindHits: int(e.GetFindHits()),
	}
	for i, h := range e.GetHits() {
		out.Hits[i] = pageapi.SearchHit{
			N: int(h.GetN()), ThreadID: h.GetThreadId(), ThreadName: h.GetThreadName(), Archived: h.GetArchived(), ItemID: h.GetItemId(),
			Ordinal: int(h.GetOrdinal()), Speaker: Named[pageapi.SearchSpeaker](h.GetSpeaker()), ItemCreatedAt: Time(h.GetItemCreatedAt()),
			Quote: h.GetQuote(), Why: h.GetWhy(), Opened: h.GetOpened(), ReportedAt: Time(h.GetReportedAt()),
		}
	}
	for i, s := range e.GetSteps() {
		out.Steps[i] = pageapi.SearchStep{
			Index: int(s.GetIndex()), Kind: Named[pageapi.SearchStepKind](s.GetKind()), Done: s.GetDone(), Failed: s.GetFailed(), Text: s.GetText(),
			Query: s.GetQuery(), Hits: int(s.GetHits()), ThreadID: s.GetThreadId(), ThreadName: s.GetThreadName(),
			FromOrdinal: int(s.GetFromOrdinal()), ToOrdinal: int(s.GetToOrdinal()),
		}
	}
	return out
}

// searchStatus has the contract's word for a search that somebody stopped.
func searchStatus(s v1.SearchStatus) pageapi.SearchStatus {
	if s == v1.SearchStatus_SEARCH_STATUS_STOPPED {
		return "cancelled"
	}
	return Named[pageapi.SearchStatus](s)
}
