package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"text/tabwriter"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// SearchBackend backs thread.search.
type SearchBackend interface {
	Search(context.Context, *connect.Request[v1.SearchThreadsRequest]) (*connect.Response[v1.SearchThreadsResponse], error)
	ListPrompts(context.Context, *connect.Request[v1.ListPromptsRequest]) (*connect.Response[v1.ListPromptsResponse], error)
}

// promptTextWidth is how many characters of a prompt a line shows.
const promptTextWidth = 100

// maxPrompts is how many prompts thread.search --role user lists at most, and MaxFullPrompts
// how many with full, whose texts are whole.
const (
	maxPrompts     = 200
	MaxFullPrompts = 50
)

// PromptsRequest is the store's question for thread.search --role user, the read's and the
// command's: one thread, the threads in projects or without one (and with thread, it alone if
// it is in them), or every thread. It asks for one more than limit, to know whether there are
// more.
func PromptsRequest(thread string, projects []string, noProject bool, query string, limit int) *v1.ListPromptsRequest {
	req := &v1.ListPromptsRequest{Scope: v1.PromptScope_PROMPT_SCOPE_ALL, Query: query, Limit: int32(limit) + 1}
	switch {
	case len(projects) > 0 || noProject:
		req.Scope, req.ProjectIds, req.ThreadId = v1.PromptScope_PROMPT_SCOPE_PROJECT, projects, thread
	case thread != "":
		req.Scope, req.ThreadId = v1.PromptScope_PROMPT_SCOPE_THREAD, thread
	}
	return req
}

// searchSpeakerWords are the speakers as thread.read names them.
var searchSpeakerWords = map[v1.SearchSpeaker]string{
	v1.SearchSpeaker_SEARCH_SPEAKER_USER:      "you",
	v1.SearchSpeaker_SEARCH_SPEAKER_ASSISTANT: "claude",
	v1.SearchSpeaker_SEARCH_SPEAKER_QUESTION:  "question",
}

// threadSearch is thread.search: threads by name and messages by their text, or with role
// user the prompts the user sent, with the arguments of the read of the same name.
func threadSearch(r *Registry, b SearchBackend) Command {
	return Command{
		Name:      "thread.search",
		JSON:      reflect.TypeFor[pageapi.ThreadSearchResult](),
		NoPalette: true,
		ReadOnly:  true,
		Title:     "Search Threads",
		Description: "Find threads by name and messages by their text (the user's, Claude's replies, questions and answers; " +
			"not tool calls) in the threads the sidebar shows, archived too. All words must occur (\"a phrase\" is one); a " +
			"capital makes it case-sensitive; words under 3 characters match names only. " +
			"--role user lists the prompts you sent instead, newest first, `<age>  <thread id>  <thread name>  <prompt>`: " +
			"not wakes, messages from threads or attachments alone, nor hidden child threads; a prompt repeated in a thread once; " +
			"with a query, those that hold its text. Hits print as `#<ordinal> <speaker> <age> <snippet>` by thread: " +
			"thread.read --after reads around one.",
		Category:     "Thread",
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "query", Type: String, Positional: true, Rest: true, Description: "The words to find (with --role user: the text, in any case)"},
			{Name: "role", Type: Enum, Enum: pageapi.SearchRole("").Values(), Description: "user: the prompts you sent, instead of names and messages"},
			{Name: "thread", Type: String, Description: "With --role user: one thread, hidden or not"},
			{Name: "projects", Type: String, Repeatable: true, Description: "Only threads in these projects"},
			{Name: "no-project", Type: Bool, Description: "With --role user: threads with no project"},
			{Name: "full", Type: Bool, Description: "With --role user: whole, up to 50"},
			inclusionArg("children", "Hidden child threads, else left out"),
			inclusionArg("subagents", "Subagents' messages, else left out"),
			{Name: "plugin", Type: String, Description: "Only the threads this plugin owns, or * for every plugin's (else left out)"},
			{Name: "all", Type: Bool, CLIOnly: true, Description: "Children, subagents and plugins' threads too"},
			{Name: "limit", Type: Int, Default: "50", Description: "Most hits (and names) shown, up to 500; prompts up to 200"},
			{Name: "per-thread", Type: Int, Default: "5", Description: "Most hits per thread, up to 500"},
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			if a.String("role") == "user" {
				return searchPrompts(ctx, b, a)
			}
			for _, name := range []string{"thread", "no-project", "full"} {
				if a.Given(name) {
					return Result{}, InvalidArg(name, "%s goes with --role user, which lists your prompts", name)
				}
			}
			if a.Int("limit") < 1 || a.Int("limit") > 500 {
				return Result{}, InvalidArg("limit", "limit must be 1 to 500, not %d", a.Int("limit"))
			}
			if a.Int("per-thread") < 1 || a.Int("per-thread") > 500 {
				return Result{}, InvalidArg("per-thread", "per-thread must be 1 to 500, not %d", a.Int("per-thread"))
			}
			if strings.TrimSpace(strings.ReplaceAll(a.String("query"), `"`, "")) == "" {
				return Result{}, InvalidArg("query", "query must have a word (--role user lists your prompts without one)")
			}
			req := &v1.SearchThreadsRequest{Query: a.String("query"), ProjectIds: projectRefs(a.String("projects")),
				Owner: PluginOwner(a.String("plugin")), Limit: int32(a.Int("limit")), PerThread: int32(a.Int("per-thread"))}
			for _, inc := range []struct {
				name string
				v    v1.SearchInclude
			}{{"children", v1.SearchInclude_SEARCH_INCLUDE_CHILDREN}, {"subagents", v1.SearchInclude_SEARCH_INCLUDE_SUBAGENTS}, {"owned", v1.SearchInclude_SEARCH_INCLUDE_OWNED}} {
				switch {
				case a.String(inc.name) == "only":
					req.Only = append(req.Only, inc.v)
				case a.String(inc.name) == "include", a.Bool("all"):
					req.Include = append(req.Include, inc.v)
				}
			}
			res, err := b.Search(ctx, connect.NewRequest(req))
			if err != nil {
				return Result{}, err
			}
			// One search, which the text and --json (as thread.search reads it) both show: a
			// second one could find something else.
			return Result{Message: FormatSearch(res.Msg, time.Now()), JSON: publicrecord.ThreadSearch(res.Msg)}, nil
		},
	}
}

// searchPrompts is thread.search --role user: the prompts the user sent, in the projects' threads
// or in all of them.
func searchPrompts(ctx context.Context, b SearchBackend, a Args) (Result, error) {
	for _, name := range []string{"children", "subagents", "plugin", "all", "per-thread"} {
		if a.Given(name) {
			return Result{}, InvalidArg(name, "--role user lists your own prompts: %s does not go with it", name)
		}
	}
	limit, most, with := a.Int("limit"), maxPrompts, "--role user"
	if a.Bool("full") {
		most, with = MaxFullPrompts, "--full"
	}
	if limit < 1 || limit > most {
		return Result{}, InvalidArg("limit", "with %s, limit must be 1 to %d, not %d", with, most, limit)
	}
	projects := projectRefs(a.String("projects"))
	if a.Bool("no-project") && len(projects) > 0 {
		return Result{}, InvalidArg("no-project", "--no-project is the threads without one: not with --projects")
	}
	req := PromptsRequest(strings.TrimSpace(a.String("thread")), projects, a.Bool("no-project"), strings.TrimSpace(a.String("query")), limit)
	res, err := b.ListPrompts(ctx, connect.NewRequest(req))
	if err != nil {
		return Result{}, err
	}
	prompts := res.Msg.GetPrompts()
	list := publicrecord.Prompts(prompts, limit, a.Bool("full"))
	return Result{Message: FormatPrompts(prompts[:min(len(prompts), limit)], time.Now()), JSON: pageapi.ThreadSearchResult{
		Threads: pageapi.ThreadNameMatches{Items: []pageapi.ThreadNameMatch{}}, Groups: pageapi.ThreadHitGroups{Items: []pageapi.ThreadHits{}}, Prompts: &list,
	}}, nil
}

// FormatSearch renders thread.search: the matching thread names, then each thread's hits
// under a line naming it, and how to read around a hit.
func FormatSearch(res *v1.SearchThreadsResponse, now time.Time) string {
	var sb strings.Builder
	threadName := func(id, name string, archived bool) string {
		if name == "" {
			name = "(unnamed)"
		}
		if archived {
			name += " (archived)"
		}
		return id + "  " + name
	}
	if len(res.GetThreads()) > 0 {
		sb.WriteString("Thread names:\n")
		for _, t := range res.GetThreads() {
			fmt.Fprintf(&sb, "  %s\n", threadName(t.GetThreadId(), t.GetName(), t.GetArchived()))
		}
	}
	switch {
	case res.GetNamesOnly():
		if len(res.GetThreads()) == 0 {
			return "no thread names match (messages need a word of 3 characters or more)"
		}
		sb.WriteString("(messages need a word of 3 characters or more)")
		return sb.String()
	case len(res.GetGroups()) == 0:
		if len(res.GetThreads()) == 0 {
			return "no matches"
		}
		sb.WriteString("no messages match")
		return sb.String()
	}
	if sb.Len() > 0 {
		sb.WriteString("\n")
	}
	shown := 0
	for _, g := range res.GetGroups() {
		shown += len(g.GetHits())
	}
	fmt.Fprintf(&sb, "Messages: %d in %s", res.GetTotalHits(), plural(int(res.GetTotalThreads()), "thread"))
	if shown < int(res.GetTotalHits()) {
		fmt.Fprintf(&sb, " (%d shown)", shown)
	}
	if res.GetTruncated() {
		sb.WriteString("; more matched than a search reads, these are among the newest: narrow the query")
	}
	sb.WriteString("\n")
	for _, g := range res.GetGroups() {
		fmt.Fprintf(&sb, "\n%s  (%s)\n", threadName(g.GetThreadId(), g.GetThreadName(), g.GetArchived()), plural(int(g.GetTotalHits()), "hit"))
		tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
		for _, h := range g.GetHits() {
			who := searchSpeakerWords[h.GetSpeaker()]
			if h.GetParentToolUseId() != "" {
				who = "subagent " + who
			}
			// The snippet whole: the daemon cut it around its matches already.
			fmt.Fprintf(tw, "  #%d\t%s\t%s\t%s\n", h.GetOrdinal(), who, age(h.GetCreatedAt().AsTime(), now), h.GetSnippet())
		}
		_ = tw.Flush()
	}
	sb.WriteString("\nRead around a hit: code-foundry thread read <thread> --after <#N-3> --limit 6")
	return sb.String()
}

// FormatPrompts renders thread.search --role user: one aligned line per prompt, its text on one
// line and cut at promptTextWidth characters.
func FormatPrompts(prompts []*v1.SentPrompt, now time.Time) string {
	if len(prompts) == 0 {
		return "no prompts"
	}
	var sb strings.Builder
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	for _, p := range prompts {
		name := p.GetThreadName()
		if name == "" {
			name = "(unnamed)"
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", age(p.GetSentAt().AsTime(), now), p.GetThreadId(), name,
			truncateRunes(oneLineText(p.GetText()), promptTextWidth))
	}
	_ = tw.Flush()
	return strings.TrimRight(sb.String(), "\n")
}
