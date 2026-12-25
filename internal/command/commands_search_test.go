package command_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/detached"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// searchBackend answers StartAgent and Report, recording the report.
type searchBackend struct {
	command.SearchServiceBackend
	report  command.ReportSearchHitParams
	left    int
	trimmed bool
}

func (b *searchBackend) StartAgent(_ context.Context, question string) (*v1.SearchEntry, error) {
	return &v1.SearchEntry{Id: "q-1", Mode: v1.SearchMode_SEARCH_MODE_AGENT, Query: question, Status: v1.SearchStatus_SEARCH_STATUS_RUNNING}, nil
}

func (b *searchBackend) Report(_ context.Context, p command.ReportSearchHitParams) (*command.ReportSearchHitResult, error) {
	b.report = p
	return &command.ReportSearchHitResult{Left: b.left, QuoteTrimmed: b.trimmed,
		Hit: &v1.AgentSearchHit{N: 2, ThreadId: p.ThreadID, ThreadName: "Poller design", Ordinal: 12, Quote: "the poller keeps"}}, nil
}

// A caller who stops waiting for a search is told that it goes on, and where it shows how it
// ends: the search runs apart from its caller.
func TestSearchWaitLeftGoesOn(t *testing.T) {
	r := command.NewRegistry()
	wait := func(ctx context.Context, _ string) (*v1.SearchEntry, error) { <-ctx.Done(); return nil, ctx.Err() }
	if err := command.RegisterSearch(r, command.SearchDeps{Search: &searchBackend{}, Wait: wait}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
	defer cancel()
	_, err := r.Invoke(ctx, command.Context{}, "search.start", map[string]string{"question": "where?"})
	var left *detached.Error
	if !errors.As(err, &left) || left.Follow != "search.list" || !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("search.start, its caller gone = %v, want that it goes on (search.list)", err)
	}
}

func TestSearchCommands(t *testing.T) {
	b := &searchBackend{left: 3}
	r := command.NewRegistry()
	done := &v1.SearchEntry{Id: "q-1", Mode: v1.SearchMode_SEARCH_MODE_AGENT, Status: v1.SearchStatus_SEARCH_STATUS_DONE, DurationMs: 34_000,
		Searches: 3, ThreadsRead: 1, CostUsd: 0.0412, ClaudeSessionId: "sid", Answer: "It skips reruns [1].",
		Hits: []*v1.AgentSearchHit{{N: 1, ThreadId: "s-a", ThreadName: "Poller design", Ordinal: 12, Quote: "do not refetch", Why: "the decision"}}}
	if err := command.RegisterSearch(r, command.SearchDeps{Search: b, Wait: func(context.Context, string) (*v1.SearchEntry, error) { return done, nil }}); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	res, err := r.Invoke(ctx, command.Context{}, "search.start", map[string]string{"question": "where?"})
	if err != nil {
		t.Fatal(err)
	}
	want := "q-1  done in 34s · 3 searches, read 1 thread · $0.0412\n" +
		"[1] Poller design #12 (s-a): \"do not refetch\" — the decision\n\n" +
		"It skips reruns [1].\n\n" +
		"Continue it as a thread: code-foundry search promote q-1"
	if res.Message != want {
		t.Errorf("search.start:\n%s\nwant\n%s", res.Message, want)
	}
	// --wait=false gives the running search at once.
	if res, err := r.Invoke(ctx, command.Context{}, "search.start", map[string]string{"question": "where?", "wait": "false"}); err != nil || !strings.HasPrefix(res.Message, "q-1  running") {
		t.Errorf("search.start --wait=false = %q, %v", res.Message, err)
	}
	for _, tt := range []struct {
		left    int
		trimmed bool
		msg     string
	}{
		{3, false, `hit [2] accepted: #12 of "Poller design" (s-b); 3 more allowed`},
		{0, false, `hit [2] accepted: #12 of "Poller design" (s-b); that was the last one a search keeps: write your answer now`},
		{3, true, `hit [2] accepted: #12 of "Poller design" (s-b); the quote was too long, so it was trimmed at a word to its first 16 characters: "the poller keeps"; 3 more allowed`},
	} {
		b.left, b.trimmed = tt.left, tt.trimmed
		res, err = r.Invoke(ctx, command.Context{Search: "q-1"}, "search.report", map[string]string{"search": "q-1", "thread": "s-b", "item": "#12",
			"quote": "it's here", "why": "because"})
		if err != nil {
			t.Fatal(err)
		}
		if res.Message != tt.msg {
			t.Errorf("search.report = %q, want %q", res.Message, tt.msg)
		}
	}
	if b.report.Item != "#12" || b.report.Quote != "it's here" || b.report.SearchID != "q-1" {
		t.Errorf("report request = %v", b.report)
	}
	if _, err := r.Invoke(ctx, command.Context{Search: "q-1"}, "search.report", map[string]string{"search": "q-1", "thread": "s-b", "item": "#12", "quote": "x"}); err == nil ||
		!strings.Contains(err.Error(), "why") {
		t.Errorf("report without --why = %v", err)
	}
}

// search.report's help names the quote lengths VerifyQuote enforces (and the run's
// prompt, which reads the constants).
func TestSearchReportQuoteRange(t *testing.T) {
	r := command.NewRegistry()
	if err := command.RegisterSearch(r, command.SearchDeps{Search: &searchBackend{}}); err != nil {
		t.Fatal(err)
	}
	c, _ := r.Get("search.report")
	want := fmt.Sprintf("(%d to %d characters)", thread.MinQuoteRunes, thread.MaxQuoteRunes)
	for _, a := range c.Args {
		if a.Name == "quote" && !strings.Contains(a.Description, want) {
			t.Errorf("--quote help = %q, want %q", a.Description, want)
		}
	}
}

// recordBackend records what RecordFind was given.
type recordBackend struct {
	command.SearchServiceBackend
	query string
	hits  int
}

func (b *recordBackend) RecordFind(_ context.Context, query string, hits int) (*v1.SearchEntry, error) {
	b.query, b.hits = query, hits
	return &v1.SearchEntry{Id: "q-2", Mode: v1.SearchMode_SEARCH_MODE_FIND, Query: query, FindHits: int32(hits)}, nil
}

// search.record passes --hits; search.list shows a Find entry's count when it has one.
func TestSearchFindHits(t *testing.T) {
	for _, tt := range []struct {
		name string
		args map[string]string
		hits int
	}{
		{"with hits", map[string]string{"query": "fingerprint", "hits": "14"}, 14},
		{"without", map[string]string{"query": "fingerprint"}, 0},
	} {
		t.Run(tt.name, func(t *testing.T) {
			b := &recordBackend{}
			r := command.NewRegistry()
			if err := command.RegisterSearch(r, command.SearchDeps{Search: b}); err != nil {
				t.Fatal(err)
			}
			if _, err := r.Invoke(context.Background(), inWindow, "search.record", tt.args); err != nil {
				t.Fatal(err)
			}
			if b.query != "fingerprint" || b.hits != tt.hits {
				t.Errorf("RecordFind got %q with %d hits, want %d", b.query, b.hits, tt.hits)
			}
		})
	}
	now := time.Date(2026, 11, 3, 12, 0, 0, 0, time.UTC)
	list := []pageapi.SearchEntry{
		{ID: "q-1", Mode: "find", Query: "fingerprint", CreatedAt: now.Add(-time.Hour), FindHits: 14},
		{ID: "q-2", Mode: "find", Query: "older", CreatedAt: now.Add(-time.Hour)},
	}
	got := command.FormatSearchHistory(list, now)
	for _, w := range []string{"fingerprint (14 hits)\n", "older"} {
		if !strings.Contains(got, w) {
			t.Errorf("history lacks %q:\n%s", w, got)
		}
	}
	if strings.Contains(got, "older (") {
		t.Errorf("an entry without a count shows one:\n%s", got)
	}
}

// search.list, of all and of one, reads once, and their text and --json are that answer. A search
// that somebody stopped (cancelled in the read) is said to be stopped.
func TestSearchReadsOnce(t *testing.T) {
	for _, tt := range []struct {
		cmd  string
		args map[string]string
		next func(n int) any
		want string
	}{
		{"search.list", nil, func(n int) any {
			return pageapi.SearchHistory{Items: []pageapi.SearchEntry{{ID: "q-1", Mode: "agent", Query: fmt.Sprintf("answer %d", n),
				State: "cancelled", Unseen: true, Hits: []pageapi.SearchHit{}, Steps: []pageapi.SearchStep{}}}}
		}, "answer 1 (stopped*, 0 hits)"},
		{"search.list", map[string]string{"search": "q-1"}, func(n int) any {
			return pageapi.SearchHistory{Items: []pageapi.SearchEntry{{ID: "q-1", Mode: "agent", Query: "where?", State: "done", Answer: fmt.Sprintf("answer %d", n), ClaudeSessionID: "sid",
				Hits: []pageapi.SearchHit{{N: 1, ThreadID: "s-a", Ordinal: 12, Quote: "do not refetch", Why: "the decision"}}, Steps: []pageapi.SearchStep{}}}}
		}, "q-1  done · 0 searches, read 0 threads\n[1] (unnamed) #12 (s-a): \"do not refetch\" — the decision\n\nanswer 1\n\nContinue it as a thread"},
	} {
		t.Run(tt.cmd+fmt.Sprint(tt.args), func(t *testing.T) {
			r := command.NewRegistry()
			if err := command.RegisterSearch(r, command.SearchDeps{Search: &searchBackend{}}); err != nil {
				t.Fatal(err)
			}
			data := changingData(r, tt.cmd, tt.next)
			res, err := r.Invoke(context.Background(), command.Context{}, tt.cmd, tt.args)
			if err != nil {
				t.Fatal(err)
			}
			readOnce(t, data, res, tt.want)
		})
	}
}
