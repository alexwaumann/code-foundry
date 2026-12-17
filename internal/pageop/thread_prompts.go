package pageop

import (
	"context"
	"errors"
	"slices"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.ThreadPrompts, threadPrompts{d}) })
}

// threadPrompts is what the user sent.
type threadPrompts struct{ Deps }

func (threadPrompts) Normalize(a *pageapi.ThreadPromptsArgs) error {
	if a.ID = strings.TrimSpace(a.ID); a.ID != "" && len(a.Projects) > 0 {
		return errors.New("give id or projects, not both")
	}
	slices.Sort(a.Projects)
	return limited(&a.Limit, 50, 200)
}

func (p threadPrompts) Read(ctx context.Context, a pageapi.ThreadPromptsArgs) (out pageapi.PromptList, err error) {
	// One more than the limit, to know whether there are more.
	q := &v1.ListPromptsRequest{Scope: v1.PromptScope_PROMPT_SCOPE_ALL, ThreadId: a.ID, ProjectIds: a.Projects, Query: a.Query, Limit: *a.Limit + 1}
	switch {
	case a.ID != "":
		q.Scope = v1.PromptScope_PROMPT_SCOPE_THREAD
	case len(a.Projects) > 0:
		q.Scope = v1.PromptScope_PROMPT_SCOPE_PROJECT
	}
	res, err := answer(p.Thread.ListPrompts(ctx, connect.NewRequest(q)))
	prompts := res.GetPrompts()
	out.Items, out.More = []pageapi.SentPrompt{}, len(prompts) > int(*a.Limit)
	for _, s := range prompts[:min(len(prompts), int(*a.Limit))] {
		sent := pageapi.SentPrompt{ThreadID: s.GetThreadId(), ThreadName: s.GetThreadName(), ItemID: s.GetItemId(), SentAt: timeOf(s.GetSentAt())}
		// 200 of them fit in one value.
		sent.Text, sent.Cut = cut(s.GetText(), maxToolText)
		if composer, long := cut(s.GetComposerText(), maxToolText); long {
			sent.Cut = true
		} else if !sent.Cut {
			sent.ComposerText = composer
		}
		out.Items = append(out.Items, sent)
	}
	return out, err
}
