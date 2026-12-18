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

// PromptsBackend backs thread.prompts.
type PromptsBackend interface {
	ListPrompts(context.Context, *connect.Request[v1.ListPromptsRequest]) (*connect.Response[v1.ListPromptsResponse], error)
}

// promptTextWidth is how many characters of a prompt a line shows.
const promptTextWidth = 100

// threadPrompts is thread.prompts: the prompts the user sent, with the arguments of
// the read of the same name.
func threadPrompts(r *Registry, b PromptsBackend) Command {
	return Command{
		Name:      "thread.prompts",
		JSON:      reflect.TypeFor[pageapi.PromptList](),
		NoIndex:   true,
		NoPalette: true,
		ReadOnly:  true,
		Title:     "List Sent Prompts",
		Description: "List the prompts you sent, newest first: one line each, `<age>  <thread id>  <thread name>  <prompt>`. " +
			"Only your own: wakes, messages threads sent, and attachment-only messages are left out, and so are hidden child " +
			"threads outside a thread's own; archived threads count. A run of the same prompt in a thread shows once. " +
			"One thread's (id), the projects' (projects), or every thread's when there is neither, as the read thread.prompts. " +
			"In a thread, yours are --id \"$CODE_FOUNDRY_THREAD\".",
		Category:     "Thread",
		NoKeybinding: true,
		Args: []ArgSpec{
			// Every thread's if left out, as the read: a default from the caller's thread could not be
			// undone by a page in a thread's tab.
			{Name: "id", Type: String, ID: ThreadID, Description: "Only this thread's" + IDHelp + " (default: every thread's)"},
			{Name: "projects", Type: String, Repeatable: true, Description: "Comma-separated projects (id, name, or a path inside one) " +
				"whose threads' prompts to list, instead of one thread's"},
			{Name: "query", Type: String, Description: "Only prompts containing this text (case-insensitive)"},
			{Name: "limit", Type: Int, Default: "50", Description: "At most this many prompts (at most 200)"},
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			if a.Int("limit") < 1 || a.Int("limit") > 200 {
				return Result{}, InvalidArg("limit", "limit must be 1 to 200, not %d", a.Int("limit"))
			}
			id, projects := strings.TrimSpace(a.String("id")), projectRefs(a.String("projects"))
			if len(projects) > 0 && id != "" {
				return Result{}, InvalidArg("projects", "give id or projects, not both")
			}
			// One more than the limit, to know whether there are more, as the read asks.
			req := &v1.ListPromptsRequest{Scope: v1.PromptScope_PROMPT_SCOPE_ALL, ThreadId: id, ProjectIds: projects,
				Query: a.String("query"), Limit: int32(a.Int("limit")) + 1}
			switch {
			case id != "":
				req.Scope = v1.PromptScope_PROMPT_SCOPE_THREAD
			case len(projects) > 0:
				req.Scope = v1.PromptScope_PROMPT_SCOPE_PROJECT
			}
			res, err := b.ListPrompts(ctx, connect.NewRequest(req))
			if err != nil {
				return Result{}, err
			}
			// The text and --json (as thread.prompts reads it) of one answer.
			prompts := res.Msg.GetPrompts()
			return Result{Message: FormatPrompts(prompts[:min(len(prompts), a.Int("limit"))], time.Now()), JSON: publicrecord.Prompts(prompts, a.Int("limit"))}, nil
		},
	}
}

// FormatPrompts renders thread.prompts: one aligned line per prompt, its text on one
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
