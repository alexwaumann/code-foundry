package command

import (
	"context"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/detached"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// search.*: the search dialog's history and its Agent mode. search.report is the hidden
// run's own verb, search.record and search.seen the dialog's; the rest are everybody's. Only
// search.remove --all is in the palette: the others take a question or an opaque id, and the
// dialog offers them on its rows.

// ReportSearchHitParams is what Search.Report takes.
type ReportSearchHitParams struct {
	SearchID string
	ThreadID string
	// The message: its item id, or its ordinal as thread search and thread read print it
	// ("#12" or "12").
	Item  string
	Quote string
	Why   string
}

// ReportSearchHitResult is what Search.Report gives.
type ReportSearchHitResult struct {
	Hit *v1.AgentSearchHit
	// How many more hits the run may report.
	Left int
	// The quote read longer than the limit, so the hit keeps its start, cut at a word.
	QuoteTrimmed bool
}

// SearchServiceBackend is what the search.* commands need of internal/api's Search.
type SearchServiceBackend interface {
	StartAgent(ctx context.Context, question string) (*v1.SearchEntry, error)
	Stop(ctx context.Context, id string) (*v1.SearchEntry, error)
	OpenHit(ctx context.Context, id string, n int) (*v1.SearchEntry, error)
	MarkSeen(ctx context.Context, id string) (*v1.SearchEntry, error)
	RecordFind(ctx context.Context, query string, hits int) (*v1.SearchEntry, error)
	Forget(ctx context.Context, id string) error
	Clear(context.Context) (int, error)
	Promote(ctx context.Context, id string) (string, error)
	Report(context.Context, ReportSearchHitParams) (*ReportSearchHitResult, error)
}

// SearchDeps are the search.* commands' dependencies. Nil Search makes them fail with
// Unimplemented.
type SearchDeps struct {
	Search SearchServiceBackend
	// Wait blocks until a search has ended (search.start waits for its answer); nil:
	// search.start returns the running search.
	Wait func(ctx context.Context, id string) (*v1.SearchEntry, error)
}

const searchCategory = "Search"

// searchQuoteRange is how long search.report's quote may be: thread.MinQuoteRunes to
// thread.MaxQuoteRunes (commands_search_test.go keeps them equal).
const searchQuoteRange = "12 to 300"

// RegisterSearch registers the search.* commands.
func RegisterSearch(r *Registry, d SearchDeps) error {
	b := d.Search
	searchArg := ArgSpec{Name: "search", Type: String, Required: true, Positional: true, Description: "The search's id (q-…; search.list lists them)"}
	// entry is res, of a change to a search, with the search as search.list gives it.
	entry := func(ctx context.Context, c Context, res Result, id string) (Result, error) {
		h, ok, err := readAs[pageapi.SearchHistory](ctx, r, c, "search.list", map[string]any{"search": id})
		switch {
		case err != nil:
			return readFailed(res, "search.list", err), nil
		case ok && len(h.Items) == 1:
			res.JSON = h.Items[0]
		}
		return res, nil
	}
	entryResult := func(ctx context.Context, c Context, e *v1.SearchEntry) (Result, error) {
		return entry(ctx, c, Result{Message: FormatSearchEntry(publicrecord.SearchEntry(e), time.Now())}, e.GetId())
	}
	return r.RegisterAll(needs(b,
		Command{
			Name: "search.start",
			Page: &PageAction{
				Changes: []string{"search.list"},
				// A search lives up to its start (30 s), the question's send (30 s) and its 2
				// minutes; a wait outlasts that.
				Takes: 4 * time.Minute,
			},
			JSON:      searchEntryJSON,
			NoPalette: true,
			Title:     "Agent Search",
			Description: "Ask a question about your earlier threads in your own words: a hidden run on the utility model searches them " +
				"and reports the messages that answer it, each verified by a quote, with a short answer. Runs up to 2 minutes; " +
				"`search promote` continues it as a thread.",
			Category:     searchCategory,
			NoKeybinding: true,
			Args: []ArgSpec{
				{Name: "question", Type: String, Required: true, Positional: true, Rest: true, Description: "The question"},
				{Name: "wait", Type: Bool, Default: "true", Description: "Wait for the answer; false gives the running search at once, which search.list follows"},
			},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				e, err := b.StartAgent(ctx, a.String("question"))
				if err != nil {
					return Result{}, err
				}
				if d.Wait == nil || !a.Bool("wait") {
					return entryResult(ctx, c, e)
				}
				done, err := d.Wait(ctx, e.GetId())
				if err != nil && ctx.Err() != nil {
					// The search runs apart from its caller: it goes on.
					return Result{}, detached.Left(ctx, "The search "+e.GetId(), "search.list")
				}
				if err != nil {
					return Result{}, err
				}
				return entryResult(ctx, c, done)
			},
		},
		Command{
			Name:         "search.stop",
			Page:         &PageAction{Changes: []string{"search.list"}},
			JSON:         searchEntryJSON,
			NoPalette:    true,
			Title:        "Stop Agent Search",
			Description:  "Stop a running agent search; it keeps the hits it reported.",
			Category:     searchCategory,
			NoKeybinding: true,
			Args:         []ArgSpec{searchArg},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				e, err := b.Stop(ctx, a.String("search"))
				if err != nil {
					return Result{}, err
				}
				return entryResult(ctx, c, e)
			},
		},
		Command{
			Name:         "search.list",
			JSON:         reflect.TypeFor[pageapi.SearchHistory](),
			NoPalette:    true,
			ReadOnly:     true,
			Title:        "Recent Searches",
			Description:  "List the search history, newest first: agent searches and the Find searches whose results you opened (the last 50). With a search, that one: an agent search's steps, verified hits and answer.",
			Category:     searchCategory,
			NoKeybinding: true,
			Args: []ArgSpec{
				{Name: "search", Type: String, Positional: true, Description: "That search alone, in full (q-…)"},
				afterArg("its next (the --json has it)"),
				{Name: "limit", Type: Int, Default: "50", Description: "At most this many, up to 50"},
			},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				var more map[string]any
				if a.String("search") != "" {
					more = map[string]any{"limit": nil} // one search is no page, not even of the flag's default
				}
				list, err := readOnce[pageapi.SearchHistory](ctx, r, c, "search.list", a, more)
				if err != nil {
					return Result{}, err
				}
				if a.String("search") != "" && len(list.Items) == 1 {
					return Result{Message: FormatSearchEntry(list.Items[0], time.Now()), JSON: list}, nil
				}
				return Result{Message: FormatSearchHistory(list.Items, time.Now()), JSON: list}, nil
			},
		},
		Command{
			Internal:     ForWindow,
			Name:         "search.seen",
			JSON:         searchEntryJSON,
			NoPalette:    true,
			Title:        "Mark Search Seen",
			Description:  "Mark a finished agent search's result seen (the search dialog does when it shows it), or with --hit one of its hits opened (when you follow its link).",
			Category:     searchCategory,
			NoKeybinding: true,
			Args:         []ArgSpec{searchArg, {Name: "hit", Type: Int, Description: "The hit's number ([n]) that was opened"}},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				id := a.String("search")
				if a.Has("hit") {
					res, err := b.OpenHit(ctx, id, a.Int("hit"))
					if err != nil {
						return Result{}, err
					}
					return entry(ctx, c, Result{Message: fmt.Sprintf("hit [%d] of %s opened", a.Int("hit"), id)}, res.GetId())
				}
				res, err := b.MarkSeen(ctx, id)
				if err != nil {
					return Result{}, err
				}
				return entry(ctx, c, Result{Message: id + " seen"}, res.GetId())
			},
		},
		Command{
			Internal:     ForWindow,
			Name:         "search.record",
			JSON:         searchEntryJSON,
			NoPalette:    true,
			Title:        "Record Find Search",
			Description:  "Record a Find search in the history (the search dialog does when you open one of its results); the same query again moves it to the top.",
			Category:     searchCategory,
			NoKeybinding: true,
			Args: []ArgSpec{
				{Name: "query", Type: String, Required: true, Positional: true, Rest: true, Description: "The query"},
				{Name: "hits", Type: Int, Description: "How many results it found (thread names and message hits), shown in Recent searches"},
			},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				res, err := b.RecordFind(ctx, a.String("query"), a.Int("hits"))
				if err != nil {
					return Result{}, err
				}
				return entry(ctx, c, Result{Message: "recorded " + res.GetId()}, res.GetId())
			},
		},
		Command{
			Name:         "search.remove",
			Page:         &PageAction{Changes: []string{"search.list"}},
			JSON:         reflect.TypeFor[pageapi.SearchesRemoved](),
			NoPalette:    true,
			Title:        "Forget Search",
			Description:  "Remove a search from the history, or with --all every one; an agent search is stopped first and its run's transcript deleted. --all asks first.",
			Category:     searchCategory,
			NoKeybinding: true,
			Args: []ArgSpec{
				{Name: "search", Type: String, Positional: true, Description: "The search's id (q-…; search.list lists them)"},
				{Name: "all", Type: Bool, Description: "Every search of the history"},
			},
			Rows: []Row{{Args: map[string]string{"all": "true"}, Title: "Clear Search History", NoKeybinding: true,
				Description: "Forget every search of the history; running agent searches are stopped and their transcripts deleted."}},
			Confirm:       "Clear the search history?",
			ConfirmDetail: "Every search and what it found is deleted. This cannot be undone.",
			ConfirmLabel:  "Clear history",
			// Only --all alone asks: with a search too, the arguments are refused before anything is asked.
			ConfirmIf: func(_ context.Context, _ Context, a Args) bool { return a.Bool("all") && a.String("search") == "" },
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				id := a.String("search")
				switch {
				case id != "" && a.Bool("all"):
					return Result{}, InvalidArg("all", "give a search or --all, not both")
				case a.Bool("all"):
					res, err := b.Clear(ctx)
					if err != nil {
						return Result{}, err
					}
					return Result{Message: "forgot " + searchesWord(res), JSON: pageapi.SearchesRemoved{Removed: res}}, nil
				case id == "":
					return Result{}, InvalidArg("search", "name the search, or give --all")
				}
				if err := b.Forget(ctx, id); err != nil {
					return Result{}, err
				}
				return Result{Message: "forgot " + id, JSON: pageapi.SearchesRemoved{Removed: 1}}, nil
			},
		},
		Command{
			Name:      "search.promote",
			Page:      &PageAction{Changes: []string{"search.list", "thread.list"}},
			JSON:      reflect.TypeFor[pageapi.SearchPromoted](),
			NoPalette: true,
			Title:     "Continue Search as Thread",
			Description: "Continue a finished agent search as a thread without a project: it keeps everything the search read, " +
				"runs on your default model with full tools, and starts with the question and the hits.",
			Category:     searchCategory,
			NoKeybinding: true,
			Args:         []ArgSpec{searchArg},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				res, err := b.Promote(ctx, a.String("search"))
				if err != nil {
					return Result{}, err
				}
				return Result{Message: "continued as thread " + res, JSON: pageapi.SearchPromoted{ThreadID: res}}, nil
			},
		},
		Command{
			Internal:  ForSearch,
			Name:      "search.report",
			JSON:      reflect.TypeFor[SearchReported](),
			NoPalette: true,
			Title:     "Report Search Hit",
			Description: "Agent search's own verb: report a message that answers the question, with an exact quote from it. " +
				"Refused, with why, when the quote is not in that message.",
			Category:     searchCategory,
			NoKeybinding: true,
			Args: []ArgSpec{
				{Name: "search", Type: String, Required: true, Description: "The search's id"},
				{Name: "thread", Type: String, Required: true, Description: "The thread's id"},
				{Name: "item", Type: String, Required: true, Description: "The message: #N as thread search and thread read print it, or its item id"},
				{Name: "quote", Type: String, Required: true, Description: "The message's words exactly as they read rendered, without markdown markers, backticks or link targets (" + searchQuoteRange + " characters); a longer one is trimmed at a word"},
				{Name: "why", Type: String, Required: true, Description: "One short line: why it answers the question"},
			},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				res, err := b.Report(ctx, ReportSearchHitParams{SearchID: a.String("search"), ThreadID: a.String("thread"),
					Item: a.String("item"), Quote: a.String("quote"), Why: a.String("why")})
				if err != nil {
					return Result{}, err
				}
				h := res.Hit
				msg := fmt.Sprintf("hit [%d] accepted: #%d of %s", h.GetN(), h.GetOrdinal(), cmpName(h.GetThreadName(), h.GetThreadId()))
				if res.QuoteTrimmed {
					// Not refused: the hit keeps the quote's start (thread.MaxQuoteRunes, as it reads).
					msg += fmt.Sprintf("; the quote was too long, so it was trimmed at a word to its first %d characters: %q", utf8.RuneCountInString(h.GetQuote()), h.GetQuote())
				}
				if res.Left == 0 {
					msg += "; that was the last one a search keeps: write your answer now"
				} else {
					msg += fmt.Sprintf("; %d more allowed", res.Left)
				}
				out := SearchReported{QuoteTrimmed: res.QuoteTrimmed, Left: res.Left}
				// The hit as search.list has it.
				h0, ok, err := readAs[pageapi.SearchHistory](ctx, r, c, "search.list", map[string]any{"search": a.String("search")})
				if err != nil {
					return readFailed(Result{Message: msg}, "search.list", err), nil
				}
				if !ok || len(h0.Items) != 1 {
					return Result{Message: msg}, nil
				}
				e := h0.Items[0]
				if i := slices.IndexFunc(e.Hits, func(x pageapi.SearchHit) bool { return x.N == int(h.GetN()) }); i >= 0 {
					out.Hit = e.Hits[i]
				}
				return Result{Message: msg, JSON: out}, nil
			},
		},
	)...)
}

// searchEntryJSON is the JSON of a command that prints a search: the search as search.list gives it.
var searchEntryJSON = reflect.TypeFor[pageapi.SearchEntry]()

// SearchReported is search.report's JSON.
type SearchReported struct {
	Hit          pageapi.SearchHit `json:"hit" doc:"As search.list has it."`
	QuoteTrimmed bool              `json:"quoteTrimmed" doc:"The quote was too long, and the hit has its first words."`
	Left         int               `json:"left" doc:"How many more hits the search keeps."`
}

// searchesWord is "1 search", "3 searches".
func searchesWord(n int) string {
	if n == 1 {
		return "1 search"
	}
	return fmt.Sprintf("%d searches", n)
}

func cmpName(name, id string) string {
	if name == "" {
		return id
	}
	return fmt.Sprintf("%q (%s)", name, id)
}

// searchStatusWord is how the CLI says a search's status: one that somebody stopped (status
// cancelled) is stopped, as `search stop` did.
func searchStatusWord(s pageapi.SearchState) string {
	if s == "cancelled" {
		return "stopped"
	}
	return string(s)
}

// FormatSearchHistory renders search.list: one line per entry.
func FormatSearchHistory(list []pageapi.SearchEntry, now time.Time) string {
	if len(list) == 0 {
		return "no searches"
	}
	var b strings.Builder
	for _, e := range list {
		if e.Mode == "find" {
			fmt.Fprintf(&b, "%s  find    %-8s  %s", e.ID, age(e.CreatedAt, now), e.Query)
			if e.FindHits > 0 {
				fmt.Fprintf(&b, " (%s)", plural(e.FindHits, "hit"))
			}
			b.WriteString("\n")
			continue
		}
		status := searchStatusWord(e.State)
		if e.Unseen {
			status += "*"
		}
		fmt.Fprintf(&b, "%s  agent   %-8s  %s (%s, %s)\n", e.ID, age(e.CreatedAt, now), e.Query, status, plural(len(e.Hits), "hit"))
	}
	return strings.TrimRight(b.String(), "\n")
}

// FormatSearchEntry renders one search: an agent search's summary line, hits and answer.
func FormatSearchEntry(e pageapi.SearchEntry, now time.Time) string {
	if e.Mode == "find" {
		return fmt.Sprintf("%s  find  %s  %s", e.ID, age(e.CreatedAt, now), e.Query)
	}
	var b strings.Builder
	fmt.Fprintf(&b, "%s  %s", e.ID, searchStatusWord(e.State))
	if e.DurationMs > 0 {
		fmt.Fprintf(&b, " in %s", (time.Duration(e.DurationMs) * time.Millisecond).Round(time.Second))
	}
	fmt.Fprintf(&b, " · %s, read %s", searchesWord(e.Searches), plural(e.ThreadsRead, "thread"))
	if e.CostUSD > 0 {
		fmt.Fprintf(&b, " · $%.4f", e.CostUSD)
	}
	if e.Error != "" {
		b.WriteString(" · " + e.Error)
	}
	b.WriteString("\n")
	for _, h := range e.Hits {
		b.WriteString(FormatSearchHit(h) + "\n")
	}
	if len(e.Hits) == 0 && e.State != "running" {
		b.WriteString("no verified hits\n")
	}
	if e.Answer != "" {
		b.WriteString("\n" + e.Answer + "\n")
	}
	if e.PromotedThreadID != "" {
		b.WriteString("\ncontinued as thread " + e.PromotedThreadID)
	} else if e.State != "running" && e.ClaudeSessionID != "" {
		b.WriteString("\nContinue it as a thread: code-foundry search promote " + e.ID)
	}
	return strings.TrimRight(b.String(), "\n")
}

// FormatSearchHit renders one verified hit: `[n] <thread> #N (<id>): "<quote>" — <why>`.
func FormatSearchHit(h pageapi.SearchHit) string {
	name := h.ThreadName
	if name == "" {
		name = "(unnamed)"
	}
	return fmt.Sprintf("[%d] %s #%d (%s): %q — %s", h.N, name, h.Ordinal, h.ThreadID, h.Quote, h.Why)
}
