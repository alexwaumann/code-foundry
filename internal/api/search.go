package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/search"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// SearchStore is the search store (*search.Store) as the search.* commands drive it.
type SearchStore interface {
	StartAgent(ctx context.Context, question string) (search.Entry, error)
	Stop(ctx context.Context, id string) (search.Entry, error)
	Wait(ctx context.Context, id string) (search.Entry, error)
	List() []search.Entry
	Get(id string) (search.Entry, error)
	OpenHit(ctx context.Context, id string, n int) (search.Entry, error)
	MarkSeen(ctx context.Context, id string) (search.Entry, error)
	RecordFind(ctx context.Context, query string, hits int) (search.Entry, error)
	Forget(ctx context.Context, id string) error
	Clear(ctx context.Context) (int, error)
	Promote(ctx context.Context, id string) (string, error)
	Report(ctx context.Context, searchID, threadID, item, quote, why string) (search.Hit, int, error)
}

var _ SearchStore = (*search.Store)(nil)

// Search is what the search.* commands do with the search store; the window and everyone else
// read the history with search.list.
type Search struct {
	store SearchStore
}

// NewSearch returns the search commands' backend over store.
func NewSearch(store SearchStore) *Search {
	return &Search{store: store}
}

// Wait blocks until search id has ended and returns it (search.start's Run).
func (h *Search) Wait(ctx context.Context, id string) (*v1.SearchEntry, error) {
	e, err := h.store.Wait(ctx, id)
	if err != nil {
		return nil, searchError(err)
	}
	return SearchEntryToProto(e), nil
}

// StartAgent starts an agent search and returns its entry, running.
func (h *Search) StartAgent(ctx context.Context, question string) (*v1.SearchEntry, error) {
	e, err := h.store.StartAgent(ctx, question)
	if err != nil {
		return nil, searchError(err)
	}
	return SearchEntryToProto(e), nil
}

// Stop stops a running search.
func (h *Search) Stop(ctx context.Context, id string) (*v1.SearchEntry, error) {
	e, err := h.store.Stop(ctx, id)
	if err != nil {
		return nil, searchError(err)
	}
	return SearchEntryToProto(e), nil
}

// OpenHit marks a hit opened.
func (h *Search) OpenHit(ctx context.Context, id string, n int) (*v1.SearchEntry, error) {
	e, err := h.store.OpenHit(ctx, id, n)
	if err != nil {
		return nil, searchError(err)
	}
	return SearchEntryToProto(e), nil
}

// MarkSeen clears the unseen flag.
func (h *Search) MarkSeen(ctx context.Context, id string) (*v1.SearchEntry, error) {
	e, err := h.store.MarkSeen(ctx, id)
	if err != nil {
		return nil, searchError(err)
	}
	return SearchEntryToProto(e), nil
}

// RecordFind records a Find entry.
func (h *Search) RecordFind(ctx context.Context, query string, hits int) (*v1.SearchEntry, error) {
	e, err := h.store.RecordFind(ctx, query, hits)
	if err != nil {
		return nil, searchError(err)
	}
	return SearchEntryToProto(e), nil
}

// Forget removes one entry.
func (h *Search) Forget(ctx context.Context, id string) error {
	if err := h.store.Forget(ctx, id); err != nil {
		return searchError(err)
	}
	return nil
}

// Clear forgets every entry.
func (h *Search) Clear(ctx context.Context) (int, error) {
	n, err := h.store.Clear(ctx)
	if err != nil {
		return 0, searchError(err)
	}
	return n, nil
}

// Promote makes a thread that continues the search's conversation.
func (h *Search) Promote(ctx context.Context, id string) (string, error) {
	threadID, err := h.store.Promote(ctx, id)
	if err != nil {
		return "", searchError(err)
	}
	return threadID, nil
}

// Report records a hit the run found.
func (h *Search) Report(ctx context.Context, p command.ReportSearchHitParams) (*command.ReportSearchHitResult, error) {
	hit, left, err := h.store.Report(ctx, p.SearchID, p.ThreadID, p.Item, p.Quote, p.Why)
	if err != nil {
		return nil, searchError(err)
	}
	return &command.ReportSearchHitResult{Hit: searchHitToProto(hit), Left: left, QuoteTrimmed: hit.QuoteTrimmed}, nil
}

func searchError(err error) error {
	var ce *connect.Error
	switch {
	case errors.As(err, &ce):
		return err
	case errors.Is(err, search.ErrNotFound):
		return connect.NewError(connect.CodeNotFound, err)
	case errors.Is(err, search.ErrInvalidArgument):
		return connect.NewError(connect.CodeInvalidArgument, err)
	case errors.Is(err, search.ErrClosed):
		// The store is closing with the daemon: the next one answers.
		return refuse.Said(pageapi.Unavailable, err)
	case errors.Is(err, search.ErrFailedPrecondition):
		return refuse.Connect(connect.CodeFailedPrecondition, err)
	case errors.Is(err, context.Canceled):
		return connect.NewError(connect.CodeCanceled, err)
	case errors.Is(err, context.DeadlineExceeded):
		return connect.NewError(connect.CodeDeadlineExceeded, err)
	}
	// Promote's Create.
	return threadError(err)
}

var searchModes = map[search.Mode]v1.SearchMode{
	search.ModeAgent: v1.SearchMode_SEARCH_MODE_AGENT,
	search.ModeFind:  v1.SearchMode_SEARCH_MODE_FIND,
}

var searchStatuses = map[search.Status]v1.SearchStatus{
	search.StatusRunning: v1.SearchStatus_SEARCH_STATUS_RUNNING,
	search.StatusDone:    v1.SearchStatus_SEARCH_STATUS_DONE,
	search.StatusFailed:  v1.SearchStatus_SEARCH_STATUS_FAILED,
	search.StatusStopped: v1.SearchStatus_SEARCH_STATUS_STOPPED,
}

var searchStepKinds = map[search.StepKind]v1.AgentSearchStepKind{
	search.StepSearch: v1.AgentSearchStepKind_AGENT_SEARCH_STEP_KIND_SEARCH,
	search.StepRead:   v1.AgentSearchStepKind_AGENT_SEARCH_STEP_KIND_READ,
	search.StepOther:  v1.AgentSearchStepKind_AGENT_SEARCH_STEP_KIND_OTHER,
}

// SearchEntryToProto is e on the API.
func SearchEntryToProto(e search.Entry) *v1.SearchEntry {
	out := &v1.SearchEntry{Id: e.ID, Mode: searchModes[e.Mode], Query: e.Query, CreatedAt: timestamp(e.CreatedAt),
		FinishedAt: timestamp(e.FinishedAt), Status: searchStatuses[e.Status], Error: e.Error, Answer: e.Answer,
		Hits: make([]*v1.AgentSearchHit, len(e.Hits)), Steps: make([]*v1.AgentSearchStep, len(e.Steps)),
		Searches: int32(e.Searches()), ThreadsRead: int32(e.ThreadsRead()), ClaudeSessionId: e.ClaudeSessionID, Model: e.Model,
		CostUsd: e.CostUSD, DurationMs: e.Duration.Milliseconds(), Unseen: e.Unseen, Version: e.Version, PromotedThreadId: e.PromotedThreadID,
		FindHits: int32(e.FindHits)}
	for i, h := range e.Hits {
		out.Hits[i] = searchHitToProto(h)
	}
	for i, s := range e.Steps {
		out.Steps[i] = searchStepToProto(s)
	}
	return out
}

func searchHitToProto(h search.Hit) *v1.AgentSearchHit {
	return &v1.AgentSearchHit{N: int32(h.N), ThreadId: h.ThreadID, ThreadName: h.ThreadName, Archived: h.Archived, ItemId: h.ItemID,
		Ordinal: h.Ordinal, Speaker: searchSpeakers[thread.Speaker(h.Speaker)], ItemCreatedAt: timestamp(h.ItemCreatedAt),
		Quote: h.Quote, Why: h.Why, Opened: h.Opened, ReportedAt: timestamp(h.ReportedAt)}
}

func searchStepToProto(s search.Step) *v1.AgentSearchStep {
	return &v1.AgentSearchStep{Index: int32(s.Index), Kind: searchStepKinds[s.Kind], Done: s.Done, Failed: s.Failed, Text: s.Text,
		Query: s.Query, Hits: int32(s.Hits), ThreadId: s.ThreadID, ThreadName: s.ThreadName, FromOrdinal: s.From, ToOrdinal: s.To}
}
