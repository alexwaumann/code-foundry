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

// The navigations from a pull request: to a tab of the app, or to a thread. Its page on GitHub
// is an address like any other, which url.open opens.

func init() {
	provide(func(Deps) plugin.Provider { return plugin.ToTab(pageapi.PRShow, prShow{}) })
	provide(func(Deps) plugin.Provider { return plugin.ToTab(pageapi.PRDiffShow, prDiffShow{}) })
	provide(func(Deps) plugin.Provider { return plugin.ToThread(pageapi.PRThreadLink, prThread("link")) })
	provide(func(Deps) plugin.Provider { return plugin.ToThread(pageapi.PRThreadAsk, prThread("ask")) })
	provide(func(Deps) plugin.Provider { return plugin.ToThread(pageapi.PRThreadExplain, prThread("explain")) })
	provide(func(Deps) plugin.Provider { return plugin.ToThread(pageapi.PRThreadFix, prThread("fix")) })
	provide(func(Deps) plugin.Provider { return plugin.ToThread(pageapi.PRThreadTask, prThreadTask{}) })
}

func prTab(kind, title string, t pageapi.PullRequestTarget) *layout.Tab {
	n := strconv.Itoa(int(t.Number))
	return &layout.Tab{Kind: kind, Title: title + "#" + n, Params: map[string]string{"slug": t.Repo, "number": n}}
}

type prShow struct{}

func (prShow) Normalize(a *pageapi.PullRequestTarget) error { return normalizeTarget(a) }

func (prShow) Find(_ context.Context, a pageapi.PullRequestTarget) (*layout.Tab, error) {
	return prTab("pullrequest", "", a), nil
}

type prDiffShow struct{}

func (prDiffShow) Normalize(a *pageapi.PRDiffShowArgs) error {
	if a.Path != "" && !gh.IsRepoPath(a.Path) {
		return errors.New("expected a repository-relative file path")
	}
	return normalizeTarget(&a.PullRequestTarget)
}

// Find leaves the path out for the diff at the file it shows already (internal/layout).
func (prDiffShow) Find(_ context.Context, a pageapi.PRDiffShowArgs) (*layout.Tab, error) {
	tb := prTab("prdiff", "Diff ", a.PullRequestTarget)
	if a.Path != "" {
		tb.Params["path"], tb.Params[layout.SeqParam] = a.Path, openedNow()
	}
	return tb, nil
}

// prThread hands the pull request to a thread, for what the word says.
type prThread string

func (prThread) Normalize(a *pageapi.PullRequestTarget) error { return normalizeTarget(a) }

func (p prThread) Find(_ context.Context, a pageapi.PullRequestTarget) (plugin.ThreadWork, error) {
	return plugin.ThreadWork{Repo: a.Repo, Number: a.Number, Operation: string(p)}, nil
}

type prThreadTask struct{}

func (prThreadTask) Normalize(a *pageapi.PRThreadTaskArgs) error {
	return normalizeTarget(&a.PullRequestTarget)
}

func (prThreadTask) Find(_ context.Context, a pageapi.PRThreadTaskArgs) (plugin.ThreadWork, error) {
	return plugin.ThreadWork{Repo: a.Repo, Number: a.Number, Operation: "task", Task: string(a.Kind)}, nil
}
