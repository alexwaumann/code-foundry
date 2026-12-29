package pageop

import (
	"context"
	"errors"
	"strconv"

	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The navigations from a pull request to a tab of the app. Its page on GitHub
// is an address like any other, which url.open opens.

func init() {
	provide(func(Deps) plugin.Provider { return plugin.ToTab(pageapi.PROpen, prOpen{}) })
}

func prTab(kind, title string, t pageapi.PullRequestTarget) *layout.Tab {
	n := strconv.Itoa(int(t.Number))
	return &layout.Tab{Kind: kind, Title: title + "#" + n, Params: map[string]string{"slug": t.Repo, "number": n}}
}

type prOpen struct{}

func (prOpen) Normalize(a *pageapi.PullRequestTarget) error { return normalizeTarget(a) }

func (prOpen) Find(_ context.Context, a pageapi.PullRequestTarget) (*layout.Tab, error) {
	return prTab("pullrequest", "", a), nil
}

type prDiffShow struct{}

func (prDiffShow) Normalize(a *prDiffShowArgs) error {
	if a.Path != "" && !gh.IsRepoPath(a.Path) {
		return errors.New("expected a repository-relative file path")
	}
	return normalizeTarget(&a.PullRequestTarget)
}

// Find leaves the path out for the diff at the file it shows already (internal/layout).
func (prDiffShow) Find(_ context.Context, a prDiffShowArgs) (*layout.Tab, error) {
	tb := prTab("prdiff", "Diff ", a.PullRequestTarget)
	if a.Path != "" {
		tb.Params["path"], tb.Params[layout.SeqParam] = a.Path, openedNow()
		a.mark(tb.Params)
	}
	return tb, nil
}
